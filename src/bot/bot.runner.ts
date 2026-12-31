import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  checkBar,
  COST_PCT,
  ExitReason,
  HOLD_BARS,
  rMultiple,
} from '../engine/exit';
import { positionSize } from '../engine/sizing';
import { CandleStore } from '../market/candle.store';
import { inTodaysPrices } from '../market/trade-prices';
import { byStockThenPattern, CaseService } from '../training/case.service';
import { TrainingStore } from '../training/training.store';
import { BotAccount, BotStore, PaperTrade } from './bot.store';
import { Brains, BrainStopped, CASE_SET } from './brains';
import { ChatService } from './chat.service';

const SAVE_EVERY_DAYS = 20;
/** A busy AI is asked again after 1 minute, then 2, 4, 8, and every 15. */
const MAX_RETRY_MINUTES = 15;
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Works through its accounts one by one. */
interface Lane {
  isAi: boolean;
  running: Promise<void> | null;
  again: boolean;
}

/** Plays each account forward one trading day at a time, from stored prices. A late run gives the same trades as a daily one. */
@Injectable()
export class BotRunner implements OnApplicationShutdown {
  private readonly log = new Logger(BotRunner.name);
  /** An AI can take hours on a free plan, so the free brains do not wait for it. */
  private readonly lanes: Lane[] = [
    { isAi: false, running: null, again: false },
    { isAi: true, running: null, again: false },
  ];
  private readonly busy = new Set<number>();
  private retry: NodeJS.Timeout | null = null;
  private retryMinutes = 1;
  private isAiBusy = false;

  constructor(
    private readonly candles: CandleStore,
    private readonly cases: CaseService,
    private readonly training: TrainingStore,
    private readonly bots: BotStore,
    private readonly brains: Brains,
    private readonly chat: ChatService,
  ) {}

  isBusyWith(accountId: number): boolean {
    return this.busy.has(accountId);
  }

  /** Brings every active account up to date. Each lane has only one run at a time. */
  async runAll(): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    await Promise.all(this.lanes.map((lane) => this.start(lane)));
  }

  /** Just after the deadline of the open chat bots. Without this, a missed pattern would seem to wait until the evening. */
  @Cron('0 16 9 * * 1-5', { timeZone: 'Asia/Kolkata' })
  afterDeadline(): void {
    void this.runFree();
  }

  /** Only the bots without an AI service. After an answer from a chat, a busy AI must not be asked again at once. */
  async runFree(): Promise<void> {
    await Promise.all(
      this.lanes.filter((l) => !l.isAi).map((l) => this.start(l)),
    );
  }

  private start(lane: Lane): Promise<void> {
    lane.again = true;
    lane.running ??= this.loop(lane).finally(() => (lane.running = null));
    return lane.running;
  }

  onApplicationShutdown(): void {
    if (this.retry) clearTimeout(this.retry);
  }

  /** Without this, a bot that hit a limit per minute would wait until the next evening. */
  private retryLater(): void {
    this.retry = setTimeout(
      () => void this.runAll(),
      this.retryMinutes * 60_000,
    );
    this.retry.unref();
    this.retryMinutes = Math.min(MAX_RETRY_MINUTES, this.retryMinutes * 2);
  }

  private async loop(lane: Lane): Promise<void> {
    while (lane.again) {
      lane.again = false;
      if (lane.isAi) this.isAiBusy = false;
      const accounts = this.bots.accounts.filter(
        (a) => (a.brain === 'AI') === lane.isAi,
      );
      for (const account of accounts) {
        this.busy.add(account.id);
        try {
          await this.run(account);
        } catch (error) {
          account.note = 'Stopped by an unexpected error. See the backend log.';
          this.log.error(
            `Account ${account.id} failed`,
            error instanceof Error ? error.stack : String(error),
          );
        }
        this.busy.delete(account.id);
      }
      try {
        this.bots.save();
      } catch (error) {
        // Nothing is lost for good: the next run repeats what was not saved.
        this.log.error(
          'Could not save the bot accounts',
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    if (lane.isAi && this.isAiBusy) this.retryLater();
  }

  private async run(account: BotAccount): Promise<void> {
    if (!account.isActive) return;
    account.note = null;
    account.blocked = null;
    let unsaved = 0;
    for (const day of this.cases.daysAfter(account.decidedThrough)) {
      // Paused or deleted meanwhile. A paused account stands still and catches up when it starts again.
      if (!account.isActive || !this.bots.accounts.includes(account)) return;
      if (account.tradedThrough < day) {
        this.chat.voidLateAnswers(account, day);
        this.open(account, day);
        this.close(account, day);
        account.values.push([day, this.valueOn(account, day)]);
        account.tradedThrough = day;
      }
      if (!(await this.decide(account, day))) return;
      account.decidedThrough = day;
      if (++unsaved % SAVE_EVERY_DAYS === 0) this.bots.save();
      await pause();
    }
  }

  private open(account: BotAccount, day: string): void {
    const value = account.values.at(-1)?.[1] ?? account.startCash;
    const waiting: BotAccount['pending'] = [];
    const queue = account.pending
      .map((order) => ({ order, item: this.training.cases.get(order.caseId)! }))
      .sort(
        (a, b) =>
          b.order.priority - a.order.priority ||
          byStockThenPattern(a.item, b.item),
      );
    for (const { order, item } of queue) {
      const bars = this.candles.bars(item.symbol);
      const i = this.candles.indexOf(item.symbol, day);
      if (i === undefined) {
        if (this.candles.isListed(item.symbol))
          waiting.push(order); // not traded that day
        else account.outcomes[item.id] = 'Left the Nifty 50';
        continue;
      }
      const base =
        bars.close[this.candles.indexOf(item.symbol, item.day)!] / 100;
      const [entry, stop, target] = [
        bars.open[i],
        item.stop * base,
        item.target * base,
      ];
      const openTrades = account.trades.filter((t) => !t.exitDay);
      const qty = positionSize(
        value,
        account.cash,
        entry,
        stop,
        account.riskPct,
      );
      const problem =
        entry <= stop
          ? 'Opened at or below the stop'
          : entry >= target
            ? 'Opened at or above the target'
            : openTrades.some((t) => t.symbol === item.symbol)
              ? 'Already holding this stock'
              : openTrades.length >= account.maxOpen
                ? 'No free slot'
                : qty < 1
                  ? 'Not enough cash'
                  : null;
      if (problem) {
        account.outcomes[item.id] = problem;
        continue;
      }
      account.cash -= qty * entry;
      account.trades.push({
        caseId: item.id,
        symbol: item.symbol,
        pattern: item.pattern,
        entryDay: day,
        entry,
        stop,
        target,
        qty,
        factor: this.candles.factorAfter(item.symbol, day),
      });
    }
    account.pending = waiting;
  }

  private close(account: BotAccount, day: string): void {
    for (const trade of account.trades) {
      if (trade.exitDay) continue;
      const bars = this.candles.bars(trade.symbol);
      const i = this.candles.indexOf(trade.symbol, day);
      if (i === undefined && this.candles.isListed(trade.symbol)) continue;
      const now = this.inTodaysPrices(trade);
      const entryIndex = this.candles.indexOf(trade.symbol, trade.entryDay)!;
      const hit: { price: number; reason: ExitReason } | null =
        i === undefined
          ? // It left the index and gets no more prices, so it could never close.
            { price: this.lastPrice(trade.symbol, day)!, reason: 'TIMEOUT' }
          : (checkBar(
              bars.open[i],
              bars.high[i],
              bars.low[i],
              now.stop,
              now.target,
              i === entryIndex,
            ) ??
            (i - entryIndex + 1 >= HOLD_BARS
              ? { price: bars.close[i], reason: 'TIMEOUT' }
              : null));
      if (!hit) continue;
      const cost = now.qty * now.entry * COST_PCT;
      account.cash += now.qty * hit.price - cost;
      trade.exitDay = day;
      trade.exit = hit.price * now.scale; // back to the entry day's prices
      trade.reason = hit.reason;
      trade.pnl = now.qty * (hit.price - now.entry) - cost;
      trade.r = rMultiple(now.entry, hit.price, now.stop);
    }
  }

  /** Returns false if the AI or the chat has not answered. The same day is then tried again on the next run. */
  private async decide(account: BotAccount, day: string): Promise<boolean> {
    const orders: BotAccount['pending'] = [];
    for (const item of this.cases.on(day, CASE_SET[account.brain])) {
      let decision = this.training.decision(account.id, item.id);
      if (!decision) {
        try {
          await this.brains.waitForTurn(account);
          // Paused or deleted during the wait: do not spend a call on it.
          if (!account.isActive || !this.bots.accounts.includes(account))
            return false;
          const answer = await this.brains.decide(account, item);
          decision = {
            caseId: item.id,
            accountId: account.id,
            brain: account.brain,
            ...(account.brain === 'AI' && {
              provider: account.providerName,
              model: account.model,
              promptVersion: account.promptVersion,
            }),
            ...answer,
            at: new Date().toISOString(),
          };
        } catch (error) {
          if (!(error instanceof BrainStopped)) throw error;
          if (!account.isActive) return false; // paused while the AI was asked
          account.note = error.message;
          account.blocked = { caseId: item.id, status: error.status };
          if (error.pause) account.isActive = false;
          else if (account.brain === 'AI') this.isAiBusy = true;
          return false;
        }
        if (!this.bots.accounts.includes(account)) return false; // deleted while the AI was thinking
        this.training.addDecision(decision);
        if (account.brain === 'AI') {
          this.retryMinutes = 1; // it answers again
          this.bots.save();
        }
      }
      if (decision.action === 'TAKE')
        orders.push({
          caseId: item.id,
          priority:
            account.brain === 'TRAINED' ? (decision.confidence ?? 0) : 0,
        });
    }
    account.pending.push(...orders);
    return true;
  }

  /** The trade as it looks after splits and bonuses since its entry. */
  inTodaysPrices(trade: PaperTrade) {
    return inTodaysPrices(
      trade,
      this.candles.factorAfter(trade.symbol, trade.entryDay),
    );
  }

  /** Latest known close on or before the day. */
  lastPrice(symbol: string, day: string): number | undefined {
    return this.candles.closeAtOrBefore(symbol, day);
  }

  private valueOn(account: BotAccount, day: string): number {
    return account.trades
      .filter((t) => !t.exitDay)
      .reduce(
        (sum, t) =>
          sum + this.inTodaysPrices(t).qty * this.lastPrice(t.symbol, day)!,
        account.cash,
      );
  }
}
