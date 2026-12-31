import { Injectable, Logger } from '@nestjs/common';
import {
  AngelClient,
  BrokerDisconnectedError,
} from '../../broker/angel.client';
import { readJson, writeJson } from '../../storage/json-file';
import { CandleStore } from '../candle.store';
import { addDays } from '../ist';
import {
  dayOf,
  IntradayRow,
  regularCandles,
  secondOfDay,
  toTime,
} from './session';
import { scaleToTraded } from './split-scale';

const FILE = 'broker-check.json';
const SYMBOL = 'RELIANCE';
const HOLIDAY = '2026-12-25';
/** The last days of the starting prices, which came from another source. Newer days are Angel One's own. */
const START_PRICES = ['2026-12-08', '2026-12-24'] as const;
/** The closing auction began at 15:15. */
const AUCTION_MONTHS = ['2026-10-01', '2026-11-30'] as const;
const FAST_REQUESTS = 35;
/** Prices have steps of 5 paise. */
const SAME = 0.051;
/** An ordinary move overnight is smaller than this. */
const MAX_STEP = 0.15;

/**
 * OK: as expected. LOOK: the app copes, but it is good to know. WRONG: something must be fixed before intraday
 * charts can be trusted. SKIPPED: there was nothing to compare.
 */
export type CheckStatus = 'OK' | 'LOOK' | 'WRONG' | 'SKIPPED';
const TITLES = {
  DAILY: 'Daily prices equal the stored ones',
  ROWS: '100 days fit in one answer',
  HOURS: 'Candles from 09:15 to 15:25',
  AUCTION: 'No ordinary trading after 15:15 from August to early December',
  MATCH: 'Intraday candles fit the daily ones',
  SPLIT: 'Prices before a split are understood',
  HOLIDAY: 'No candles on a holiday',
  SPEED: `${FAST_REQUESTS} requests without a refusal`,
};
export type CheckId = keyof typeof TITLES;
interface Finding {
  status: CheckStatus;
  detail: string;
}
export interface CheckResult {
  at: string;
  checks: ({ id: CheckId; title: string } & Finding)[];
}

const ok = (detail: string): Finding => ({ status: 'OK', detail });
const look = (detail: string): Finding => ({ status: 'LOOK', detail });
const wrong = (detail: string): Finding => ({ status: 'WRONG', detail });
const skipped = (detail: string): Finding => ({ status: 'SKIPPED', detail });
const rupees = (n: number) => n.toFixed(2);
const clock = (t: number) => {
  const minutes = secondOfDay(t) / 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
};

/** Compares real answers of Angel One with what the app expects. Only reads prices, and saves none of them. */
@Injectable()
export class BrokerCheck {
  private readonly log = new Logger(BrokerCheck.name);
  private running: Promise<void> | null = null;
  private progress: string | null = null;
  private result = readJson<CheckResult | null>(FILE, null);

  constructor(
    private readonly angel: AngelClient,
    private readonly candles: CandleStore,
  ) {}

  state() {
    return { progress: this.progress, result: this.result };
  }

  /** Takes over a minute, because the app never sends more than 32 requests a minute. */
  start(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = null;
      this.progress = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const recent: IntradayRow[] = [];
    const auction: IntradayRow[] = [];
    const steps: Record<CheckId, () => Finding | Promise<Finding>> = {
      DAILY: () => this.checkDaily(),
      ROWS: () => this.checkRows(),
      HOURS: async () => {
        const to = this.lastKnownDay();
        recent.push(...(await this.ask(addDays(to, -9), to)));
        return checkHours(recent);
      },
      AUCTION: async () => {
        auction.push(...(await this.ask(...AUCTION_MONTHS)));
        return checkAuction(auction);
      },
      MATCH: () => this.checkMatch(recent, auction),
      SPLIT: () => this.checkSplit(),
      HOLIDAY: async () => {
        const rows = await this.ask(HOLIDAY, HOLIDAY);
        return rows.length
          ? wrong(
              `Angel One sent ${rows.length} candles for ${HOLIDAY}, when the market was closed.`,
            )
          : ok(`Nothing for ${HOLIDAY}, and no error.`);
      },
      SPEED: () => this.checkSpeed(),
    };

    const checks: CheckResult['checks'] = [];
    let hasEnded = false;
    for (const id of Object.keys(steps) as CheckId[]) {
      this.progress = `${checks.length + 1} of ${Object.keys(steps).length}: ${TITLES[id]}`;
      let finding = skipped('Not reached, because the session ended before.');
      if (!hasEnded)
        try {
          finding = await steps[id]();
        } catch (error) {
          hasEnded = error instanceof BrokerDisconnectedError;
          const message =
            error instanceof Error ? error.message : String(error);
          this.log.warn(`${id}: ${message}`);
          finding = wrong(`Angel One answered with an error: ${message}`);
        }
      checks.push({ id, title: TITLES[id], ...finding });
    }
    this.result = { at: new Date().toISOString(), checks };
    writeJson(FILE, this.result);
  }

  private get token(): string {
    return this.candles.stocks.find((s) => s.symbol === SYMBOL)!.token;
  }

  private ask(
    from: string,
    to: string,
    token = this.token,
  ): Promise<IntradayRow[]> {
    return this.angel.intradayCandles(token, from, to);
  }

  private lastKnownDay(): string {
    return this.candles.bars(SYMBOL).day.at(-1)!;
  }

  private knownDays(from: string, to: string): string[] {
    return this.candles.bars(SYMBOL).day.filter((d) => d >= from && d <= to);
  }

  private async checkDaily(): Promise<Finding> {
    const rows = await this.angel.dailyCandles(this.token, ...START_PRICES);
    const received = new Map(rows.map((r) => [r[0], r]));
    const bars = this.candles.bars(SYMBOL);
    const days = this.knownDays(...START_PRICES);
    if (!days.length) return skipped('There are no stored prices to compare.');
    const missing = days.filter((d) => !received.has(d));
    if (missing.length)
      return wrong(
        `Angel One sent no daily candle for ${missing.length} of ${days.length} days, such as ${missing[0]}.`,
      );
    const differences = days.flatMap((day) => {
      const i = bars.day.indexOf(day);
      return (['open', 'high', 'low', 'close'] as const).flatMap((name, k) => {
        const theirs = received.get(day)![k + 1] as number;
        return Math.abs(theirs - bars[name][i]) > SAME
          ? [
              `${day} ${name}: Angel One ${rupees(theirs)}, stored ${rupees(bars[name][i])}`,
            ]
          : [];
      });
    });
    return differences.length
      ? wrong(
          `${differences.length} of ${4 * days.length} prices of ${SYMBOL} differ. ${differences.slice(0, 3).join('. ')}. Compare them with nseindia.com. If only closes differ, Angel One may leave out the closing auction. Do not let the bots go on before this is clear.`,
        )
      : ok(`${days.length} days of ${SYMBOL} are the same.`);
  }

  private async checkRows(): Promise<Finding> {
    const to = this.lastKnownDay();
    const from = addDays(to, -99);
    const rows = await this.ask(from, to);
    const days = new Set(rows.map(([t]) => dayOf(t)));
    const expected = this.knownDays(from, to);
    const missing = expected.filter((d) => !days.has(d));
    if (!missing.length)
      return ok(`${rows.length} candles for ${expected.length} days.`);
    const text = `${rows.length} candles, and ${missing.length} of ${expected.length} days are missing, such as ${missing[0]}.`;
    return rows.length >= 400
      ? look(
          `${text} The answer was cut off. The app notices this and asks for fewer days, so loading takes longer.`,
        )
      : wrong(text);
  }

  private checkMatch(recent: IntradayRow[], auction: IntradayRow[]): Finding {
    const rows = regularCandles([...auction, ...recent], Date.now() / 1000);
    const bars = this.candles.bars(SYMBOL);
    const days = [...new Set(rows.map(([t]) => dayOf(t)))].filter((d) =>
      bars.day.includes(d),
    );
    if (!days.length) return skipped('There were no candles to compare.');
    const shares: number[] = [];
    const differences = days.flatMap((day) => {
      const i = bars.day.indexOf(day);
      const f = this.candles.factorAfter(SYMBOL, day);
      const own = rows.filter(([t]) => dayOf(t) === day);
      const received = {
        high: Math.max(...own.map((r) => r[2])),
        low: Math.min(...own.map((r) => r[3])),
      };
      const daily = { high: bars.high[i], low: bars.low[i] };
      const k = (scaleToTraded(received, daily, f) ?? f) / f;
      const [high, low] = [received.high * k, received.low * k];
      const volume = own.reduce((sum, r) => sum + r[5], 0) / k;
      shares.push(volume / bars.volume[i]);
      return Math.abs(high - bars.high[i]) > SAME ||
        Math.abs(low - bars.low[i]) > SAME
        ? [
            `${day}: ${rupees(low)} to ${rupees(high)}, daily ${rupees(bars.low[i])} to ${rupees(bars.high[i])}`,
          ]
        : [];
    });
    const share = Math.round(
      100 * shares.sort((a, b) => a - b)[Math.floor(shares.length / 2)],
    );
    const volume = `The candles hold ${share}% of the daily volume on a middle day.`;
    // The auction can set the day's high or low, so a few days may differ.
    if (differences.length > days.length / 10)
      return wrong(
        `High or low differ on ${differences.length} of ${days.length} days. ${differences.slice(0, 2).join('. ')}. ${volume}`,
      );
    return share < 60 || share > 102
      ? look(`High and low fit. ${volume} Expected are 60% to 100%.`)
      : ok(
          `High and low are the same on ${days.length - differences.length} of ${days.length} days. ${volume}`,
        );
  }

  /** Looks at the step between the last price before a split and the first one after it. */
  private async checkSplit(): Promise<Finding> {
    const split = this.candles.latestSplit();
    if (!split) return skipped('No split in the stored prices.');
    const { symbol, token, exDate, factor } = split;
    const [from, to] = [addDays(exDate, -9), addDays(exDate, 5)];
    const name = `${symbol}, split on ${exDate}`;
    const isAdjusted = (before: number, after: number): boolean | null => {
      const off = (step: number) => Math.abs(before / after / step - 1);
      if (Math.min(off(1), off(factor)) > MAX_STEP) return null;
      return off(1) < off(factor);
    };

    const daily = await this.angel.dailyCandles(token, from, to);
    const old = daily.filter((r) => r[0] < exDate);
    const first = daily.find((r) => r[0] >= exDate);
    if (!old.length || !first)
      return wrong(`${name}: Angel One sent no daily prices around that day.`);
    if (!isAdjusted(old.at(-1)![4], first[1]))
      return wrong(
        `${name}: the daily prices before it are not adjusted, from ${rupees(old.at(-1)![4])} to ${rupees(first[1])}. The daily update expects adjusted ones and would save wrong prices. Do not let the bots go on before this is clear.`,
      );
    const bars = this.candles.bars(symbol);
    const shares = old
      .map((r) => r[5] / bars.volume[bars.day.indexOf(r[0])])
      .filter((s) => s > 0)
      .sort((a, b) => a - b);
    const share = shares[Math.floor(shares.length / 2)] ?? 1;
    if (Math.abs(share * factor - 1) < Math.abs(share - 1))
      return wrong(
        `${name}: the daily volumes before it are not adjusted, only the prices. The daily update expects both, so volumes before a split are saved wrong.`,
      );

    const rows = regularCandles(
      await this.ask(from, to, token),
      Date.now() / 1000,
    );
    const start = toTime(exDate, '00:00');
    const last = rows.filter((r) => r[0] < start).at(-1);
    const next = rows.find((r) => r[0] >= start);
    if (!last || !next)
      return wrong(
        `${name}: Angel One sent no 5-minute prices around that day.`,
      );
    const isIntradayAdjusted = isAdjusted(last[4], next[1]);
    if (isIntradayAdjusted === null)
      return wrong(
        `${name}: the 5-minute prices go from ${rupees(last[4])} to ${rupees(next[1])}, which fits neither adjusted prices nor prices as traded.`,
      );
    return ok(
      `${name}: daily prices come already adjusted, 5-minute prices ${isIntradayAdjusted ? 'already adjusted too' : 'as traded'}. The app handles this.`,
    );
  }

  /** One small request for each of 35 stocks, at the speed of the daily update. */
  private async checkSpeed(): Promise<Finding> {
    const day = this.lastKnownDay();
    const before = this.angel.refusals;
    for (const [i, { token }] of this.candles.stocks
      .slice(0, FAST_REQUESTS)
      .entries()) {
      await this.angel.intradayCandles(token, day, day);
      if (this.angel.refusals > before)
        return look(
          `Angel One refused request ${i + 1} as too many. The app waited a minute and went on. If this happens often, it must ask more slowly.`,
        );
    }
    return ok(`${FAST_REQUESTS} requests at 32 a minute.`);
  }
}

function checkHours(rows: IntradayRow[]): Finding {
  const traded = rows.filter((r) => r[5] > 0);
  const days = [...new Set(traded.map(([t]) => dayOf(t)))];
  if (!days.length)
    return wrong('Angel One sent no candles for the last days.');
  const others = days.flatMap((day) => {
    const times = traded.filter(([t]) => dayOf(t) === day).map(([t]) => t);
    const [first, last] = [Math.min(...times), Math.max(...times)];
    return first === toTime(day, '09:15') && last === toTime(day, '15:25')
      ? []
      : [`${day}: ${clock(first)} to ${clock(last)}`];
  });
  return others.length
    ? wrong(
        `Other times on ${others.length} of ${days.length} days. ${others.slice(0, 3).join('. ')}. The trading hours in session.ts must be corrected.`,
      )
    : ok(`The same on all of the last ${days.length} days.`);
}

/** After 15:15 the app expects one candle with trades, the auction itself, and nothing else. */
function checkAuction(rows: IntradayRow[]): Finding {
  const days = [...new Set(rows.map(([t]) => dayOf(t)))];
  if (!days.length)
    return wrong('Angel One sent no candles for October and November.');
  const late = days.filter(
    (day) =>
      rows.filter(
        ([t, , , , , volume]) =>
          volume > 0 && dayOf(t) === day && t >= toTime(day, '15:15'),
      ).length > 1,
  );
  return late.length > days.length / 10
    ? wrong(
        `Several candles with trades after 15:15 on ${late.length} of ${days.length} days, such as ${late[0]}. The app leaves them out now, so the rule in session.ts must be looked at.`,
      )
    : ok(`At most one candle with trades after 15:15, on ${days.length} days.`);
}
