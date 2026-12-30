import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AngelClient } from '../../broker/angel.client';
import { CandleStore, Stock } from '../candle.store';
import { addDays, daysBetween, istNow, lastCompletedDay } from '../ist';
import { aggregate } from './aggregate';
import { MarketDb } from './market.db';
import { BASE_SECONDS, dayOf, IntradayRow, regularCandles } from './session';

export const TIMEFRAMES = { '5m': 300, '15m': 900, '1h': 3600 } as const;
export type Timeframe = keyof typeof TIMEFRAMES;

/** Angel One allows 100 days of 5-minute candles in one request. */
const DAYS_PER_REQUEST = 100;
/** An answer with fewer rows was not cut off. The smallest limit that developers report is 500. */
const MAYBE_CUT = 400;
const MAX_TRIES = 3;
const MINUTE_MS = 60_000;

/** Intraday candles for the charts. Loaded when a chart is opened; the bots do not use them. */
@Injectable()
export class IntradayService {
  private readonly log = new Logger(IntradayService.name);
  /** Gets smaller if Angel One cuts its answers off. */
  private daysPerRequest = DAYS_PER_REQUEST;
  private readonly loading = new Map<string, Promise<void>>();
  /** Days that are not complete yet, or may be a holiday, as "stock|day": ask again after this time. */
  private readonly notBefore = new Map<string, number>();

  constructor(
    private readonly db: MarketDb,
    private readonly angel: AngelClient,
    private readonly candles: CandleStore,
  ) {}

  view(symbol: string, timeframe: Timeframe, limit: number, before?: number) {
    this.find(symbol);
    const seconds = TIMEFRAMES[timeframe];
    // One candle more than needed, because the first one may be incomplete.
    const rows = this.db.candles(
      symbol,
      ((limit + 1) * seconds) / BASE_SECONDS,
      before,
    );
    const span = this.db.span(symbol);
    const from = span && dayOf(span.first);
    return {
      symbol,
      candles: aggregate(this.adjusted(symbol, rows), seconds)
        .slice(-limit)
        .map(([time, open, high, low, close, volume]) => ({
          time,
          open,
          high,
          low,
          close,
          volume,
        })),
      from,
      through: span && dayOf(span.last),
      hasOlder: this.missingDays(symbol).some((d) => !from || d < from),
    };
  }

  /** Asks Angel One for the newest days that are missing. One request, unless the answer was cut off. */
  load(symbol: string, now = new Date()): Promise<void> {
    let running = this.loading.get(symbol);
    if (!running) {
      running = this.loadNewest(symbol, now).finally(() =>
        this.loading.delete(symbol),
      );
      this.loading.set(symbol, running);
    }
    return running;
  }

  private async loadNewest(symbol: string, now: Date): Promise<void> {
    const { token } = this.find(symbol);
    for (let i = 0; i < MAX_TRIES; i++) {
      const range = this.nextRange(symbol, now);
      if (!range) return;
      const [from, to] = range;
      const rows = await this.angel.intradayCandles(token, from, to);
      if (!this.keep(symbol, from, to, rows, now)) return;
    }
  }

  /** The newest missing day, and the missing days right before it. */
  private nextRange(symbol: string, now: Date): [string, string] | null {
    const isOpen = (d: string) =>
      (this.notBefore.get(`${symbol}|${d}`) ?? 0) <= now.getTime();
    const missing = this.missingDays(symbol, now).filter(isOpen);
    const to = missing.at(-1);
    if (!to) return null;
    const earliest = addDays(to, 1 - this.daysPerRequest);
    const loaded = [...this.db.loadedDays(symbol)]
      .filter((d) => d < to && d >= earliest)
      .sort()
      .at(-1);
    return [loaded ? addDays(loaded, 1) : earliest, to];
  }

  /** Saves the answer. Returns true if its newest days were cut off and should be asked for again. */
  private keep(
    symbol: string,
    from: string,
    to: string,
    all: IntradayRow[],
    now: Date,
  ): boolean {
    const final = lastCompletedDay(now);
    const known = this.candles.bars(symbol).day;
    const rows = regularCandles(all, now.getTime() / 1000);
    const days = [...new Set(rows.map(([t]) => dayOf(t)))].sort();
    const has = new Set(days);
    const expected = this.tradingDays(symbol, now).filter(
      (d) => d >= from && d <= to,
    );
    const certain = expected.filter((d) => d <= (known.at(-1) ?? ''));
    const mayBeCut = all.length >= MAYBE_CUT;
    const isStartCut = mayBeCut && certain.length > 0 && !has.has(certain[0]);
    const isEndCut =
      mayBeCut && certain.length > 0 && !has.has(certain.at(-1)!);

    // The day at the cut has only a part of its candles.
    const complete = new Set(
      days.slice(isStartCut ? 1 : 0, isEndCut ? -1 : undefined),
    );
    const isNewest = ![...this.db.loadedDays(symbol)].some((d) => d > to);
    const done = expected.filter((d) => {
      if (d > final) return false; // still trading
      if (has.has(d)) return complete.has(d);
      // Nothing for a day that did have trading. Believe it only if the answer is whole, and not simply empty.
      const isInside =
        !(isStartCut && d < days[0]) && !(isEndCut && d > days.at(-1)!);
      return certain.includes(d) && isInside && (rows.length > 0 || !isNewest);
    });
    this.db.save(
      symbol,
      rows.filter(([t]) => complete.has(dayOf(t)) || dayOf(t) > final),
      done,
    );
    this.waitForOthers(symbol, expected, done, now, isStartCut || isEndCut);

    if (!isEndCut) return false;
    const [first, last] = [[...complete][0], [...complete].at(-1)];
    this.daysPerRequest = first ? daysBetween(first, last!) + 1 : 1;
    this.log.warn(
      `Angel One sent only ${all.length} candles. Asking for ${this.daysPerRequest} days at a time from now on.`,
    );
    return true;
  }

  /** Days without a full answer must not be asked for again at once, or older ones would never get their turn. */
  private waitForOthers(
    symbol: string,
    expected: string[],
    done: string[],
    now: Date,
    isCut: boolean,
  ): void {
    if (isCut) return;
    const today = istNow(now).day;
    for (const day of expected)
      if (!done.includes(day))
        this.notBefore.set(
          `${symbol}|${day}`,
          now.getTime() + (day === today ? 5 : 30) * MINUTE_MS,
        );
  }

  private missingDays(symbol: string, now = new Date()): string[] {
    const loaded = this.db.loadedDays(symbol);
    return this.tradingDays(symbol, now).filter((d) => !loaded.has(d));
  }

  /** The days of the daily candles, and after them every weekday: a holiday among those is not known yet. */
  private tradingDays(symbol: string, now: Date): string[] {
    const known = this.candles.bars(symbol).day;
    const { day: today, minutes } = istNow(now);
    const last = known.at(-1);
    if (!last) return [];
    const newer: string[] = [];
    for (let d = addDays(last, 1); d <= today; d = addDays(d, 1))
      if (![0, 6].includes(new Date(d).getUTCDay())) newer.push(d);
    // Before 09:20 there is no finished candle.
    return [...known, ...newer].filter(
      (d) => d < today || (d === today && minutes >= 9 * 60 + 20),
    );
  }

  private adjusted(symbol: string, rows: IntradayRow[]): IntradayRow[] {
    const factors = new Map<string, number>();
    return rows.map(([t, open, high, low, close, volume]) => {
      const day = dayOf(t);
      let f = factors.get(day);
      if (f === undefined) {
        f = this.candles.factorAfter(symbol, day);
        factors.set(day, f);
      }
      return [t, open / f, high / f, low / f, close / f, volume * f];
    });
  }

  private find(symbol: string): Stock {
    const stock = this.candles.stocks.find((s) => s.symbol === symbol);
    if (!stock)
      throw new NotFoundException(`${symbol} is not in the Nifty 50 list`);
    return stock;
  }
}
