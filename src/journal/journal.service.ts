import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BotStore } from '../bot/bot.store';
import { checkBar, COST_PCT, rMultiple } from '../engine/exit';
import { computeMetrics } from '../engine/metrics';
import { CandleStore } from '../market/candle.store';
import { istNow } from '../market/ist';
import { inTodaysPrices, TradePrices } from '../market/trade-prices';
import { readJson, writeJson } from '../storage/json-file';
import { TrainingStore } from '../training/training.store';

/** Something the owner read about the stock. The app sets the time, so it always shows what was known when. */
export interface News {
  at: string;
  text: string;
  link: string | null;
}

/** One of the owner's own paper trades. All prices are in the money of the entry day. */
export interface JournalTrade extends TradePrices {
  id: number;
  symbol: string;
  caseId?: string;
  entryDay: string;
  enteredAt: string;
  /** The stop at entry. R is always measured against this one, even if the stop is moved. */
  firstStop: number;
  /** Every change of plan, so moved stops cannot be forgotten. */
  changes: { day: string; stop: number; target: number }[];
  notes: string;
  /** Only added to, never changed. Missing in trades from before this existed. */
  news?: News[];
  /** Stop and target were checked on daily candles through this day. */
  checkedThrough: string;
  exitDay?: string;
  exit?: number;
  reason?: 'STOP' | 'TARGET' | 'MANUAL';
  /** What the owner entered, if later prices showed that the plan had closed the trade before. */
  closedByHand?: { day: string; price: number };
}

export interface NewTrade {
  symbol: string;
  caseId?: string;
  qty: number;
  entry: number;
  stop: number;
  target: number;
  notes?: string;
}

const FILE = 'journal.json';
/** Catches typing mistakes such as 14500 for 1450. */
const MAX_DISTANCE = 0.2;
const MAX_NEWS = 50;

@Injectable()
export class JournalService {
  readonly trades = readJson<JournalTrade[]>(FILE, []);

  constructor(
    private readonly candles: CandleStore,
    private readonly training: TrainingStore,
    private readonly bots: BotStore,
  ) {}

  add(input: NewTrade, now = new Date()): JournalTrade {
    const last = this.candles.lastDay(input.symbol);
    if (!last)
      throw new NotFoundException(`There are no prices for ${input.symbol}`);
    checkPlan(input.stop, input.entry, input.target);
    const close = this.candles.closeAtOrBefore(input.symbol, last)!;
    if (Math.abs(input.entry / close - 1) > MAX_DISTANCE)
      throw new BadRequestException(
        `The entry is more than 20% away from the last close of ${close.toFixed(2)}`,
      );
    if (
      input.caseId &&
      this.training.cases.get(input.caseId)?.symbol !== input.symbol
    )
      throw new BadRequestException('That pattern belongs to another stock');
    const day = istNow(now).day;
    const trade: JournalTrade = {
      id: Math.max(0, ...this.trades.map((t) => t.id)) + 1,
      ...input,
      notes: input.notes ?? '',
      entryDay: day,
      enteredAt: now.toISOString(),
      firstStop: input.stop,
      changes: [],
      // The entry day's candle also holds prices from before the entry, so checks start the day after.
      checkedThrough: day,
      factor: this.candles.factorAfter(input.symbol, day),
    };
    this.trades.push(trade);
    this.save();
    return trade;
  }

  /**
   * Closes trades whose stop or target was reached on a new daily candle. Also looks at the days before a
   * trade was closed by hand: prices can arrive late, and the plan comes first.
   */
  settle(): void {
    for (const trade of this.trades) {
      if (trade.exitDay && trade.reason !== 'MANUAL') continue;
      const bars = this.candles.bars(trade.symbol);
      for (let i = 0; i < bars.day.length; i++) {
        if (bars.day[i] <= trade.checkedThrough) continue;
        if (trade.exitDay && bars.day[i] >= trade.exitDay) break;
        const { scale } = this.today(trade);
        const plan = planOn(trade, bars.day[i]);
        const hit = checkBar(
          bars.open[i],
          bars.high[i],
          bars.low[i],
          plan.stop / scale,
          plan.target / scale,
          false,
        );
        trade.checkedThrough = bars.day[i];
        if (!hit) continue;
        if (trade.exitDay)
          trade.closedByHand = { day: trade.exitDay, price: trade.exit! };
        trade.exitDay = bars.day[i];
        trade.exit = hit.price * scale;
        trade.reason = hit.reason;
        break;
      }
    }
    this.save();
  }

  update(
    id: number,
    change: {
      notes?: string;
      stop?: number;
      target?: number;
      exitPrice?: number;
    },
    now = new Date(),
  ): JournalTrade {
    const trade = this.find(id);
    const { scale, entry, ...plan } = this.today(trade);
    const changesPrices =
      change.stop !== undefined ||
      change.target !== undefined ||
      change.exitPrice !== undefined;
    if (changesPrices && trade.exitDay)
      throw new ConflictException('This trade is already closed');
    const day = istNow(now).day;
    if (change.stop !== undefined || change.target !== undefined) {
      const stop = change.stop ?? plan.stop;
      const target = change.target ?? plan.target;
      if (stop >= target)
        throw new BadRequestException('The stop must be below the target');
      trade.changes.push({ day, stop: trade.stop, target: trade.target });
      trade.stop = stop * scale;
      trade.target = target * scale;
    }
    if (change.exitPrice !== undefined) {
      if (Math.abs(change.exitPrice / entry - 1) > 0.5)
        throw new BadRequestException(
          'The exit is more than 50% away from the entry',
        );
      trade.exitDay = day;
      trade.exit = change.exitPrice * scale;
      trade.reason = 'MANUAL';
    }
    if (change.notes !== undefined) trade.notes = change.notes;
    this.save();
    return trade;
  }

  /** Only while the trade is open. News added later would explain what already happened. */
  addNews(
    id: number,
    { text, link }: { text: string; link?: string },
    now = new Date(),
  ): JournalTrade {
    const trade = this.find(id);
    if (trade.exitDay)
      throw new ConflictException('This trade is already closed');
    const news = (trade.news ??= []);
    if (news.length >= MAX_NEWS)
      throw new ConflictException(
        `A trade can have at most ${MAX_NEWS} news notes`,
      );
    news.push({ at: now.toISOString(), text, link: link ?? null });
    this.save();
    return trade;
  }

  /** Only for entries made by mistake. A closed trade is part of the record. */
  remove(id: number): void {
    const trade = this.find(id);
    if (trade.exitDay)
      throw new ConflictException('A closed trade cannot be deleted');
    this.trades.splice(this.trades.indexOf(trade), 1);
    this.save();
  }

  view(trade: JournalTrade) {
    const now = this.today(trade);
    const lastDay = this.candles.lastDay(trade.symbol)!;
    // Before the first candle after the entry, the trade is worth what was paid.
    const last =
      lastDay > trade.entryDay
        ? this.candles.closeAtOrBefore(trade.symbol, lastDay)!
        : now.entry;
    const exit = trade.exit === undefined ? null : trade.exit / now.scale;
    const firstStop = trade.firstStop / now.scale;
    const cost = exit === null ? 0 : now.qty * now.entry * COST_PCT;
    return {
      id: trade.id,
      symbol: trade.symbol,
      caseId: trade.caseId ?? null,
      pattern: trade.caseId
        ? (this.training.cases.get(trade.caseId)?.pattern ?? null)
        : null,
      entryDay: trade.entryDay,
      qty: now.qty,
      entry: now.entry,
      stop: now.stop,
      firstStop,
      target: now.target,
      planChanges: trade.changes.length,
      notes: trade.notes,
      news: trade.news ?? [],
      exitDay: trade.exitDay ?? null,
      exit,
      reason: trade.reason ?? null,
      last,
      pnl: now.qty * ((exit ?? last) - now.entry) - cost,
      r:
        exit === null
          ? (last - now.entry) / (now.entry - firstStop)
          : rMultiple(now.entry, exit, firstStop),
    };
  }

  overview() {
    const views = this.trades.map((t) => this.view(t));
    const closed = views
      .filter((v) => v.exitDay)
      .sort((a, b) => (a.exitDay! < b.exitDay! ? -1 : 1));
    return {
      trades: views.sort((a, b) => b.id - a.id),
      stats: {
        ...computeMetrics(closed.map((v) => v.r)),
        pnl: closed.reduce((sum, v) => sum + v.pnl, 0),
      },
      comparison: this.comparison(closed.map((v) => v.r)),
    };
  }

  /** The bots' trades opened since the owner's first one, so all had the same market. */
  private comparison(own: number[]) {
    const since = this.trades.map((t) => t.entryDay).sort()[0];
    if (!since) return null;
    const bots = this.bots.accounts.map((a) => ({
      name: a.name,
      isYou: false,
      ...computeMetrics(
        a.trades
          .filter((t) => t.exitDay && t.entryDay >= since)
          .sort((x, y) => (x.exitDay! < y.exitDay! ? -1 : 1))
          .map((t) => t.r!),
      ),
    }));
    return {
      since,
      rows: [{ name: 'You', isYou: true, ...computeMetrics(own) }, ...bots],
    };
  }

  private today(trade: JournalTrade) {
    return inTodaysPrices(
      trade,
      this.candles.factorAfter(trade.symbol, trade.entryDay),
    );
  }

  private find(id: number): JournalTrade {
    const trade = this.trades.find((t) => t.id === id);
    if (!trade) throw new NotFoundException('That trade does not exist');
    return trade;
  }

  private save(): void {
    writeJson(FILE, this.trades);
  }
}

/** The stop and target in force on a day, also when its candle arrives after the plan was changed. */
function planOn(
  trade: JournalTrade,
  day: string,
): { stop: number; target: number } {
  const plans = [
    ...trade.changes,
    { day: '9999', stop: trade.stop, target: trade.target },
  ];
  const i = plans.findIndex((p) => p.day >= day);
  if (plans[i].day !== day) return plans[i];
  // Changed on this very day: a candle does not say whether a price came before or after.
  // Close only if the price went past both the old and the new plan.
  const sameDay = plans
    .slice(i)
    .filter((p, k, all) => k === 0 || all[k - 1].day === day);
  return {
    stop: Math.min(...sameDay.map((p) => p.stop)),
    target: Math.max(...sameDay.map((p) => p.target)),
  };
}

function checkPlan(stop: number, entry: number, target: number): void {
  if (stop >= entry)
    throw new BadRequestException('The stop must be below the entry');
  if (target <= entry)
    throw new BadRequestException('The target must be above the entry');
}
