import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AngelClient, BrokerDisconnectedError } from '../broker/angel.client';
import { BotRunner } from '../bot/bot.runner';
import { JournalService } from '../journal/journal.service';
import { CaseService } from '../training/case.service';
import { BackupService } from '../storage/backup.service';
import { uncoveredGap } from './adjustment';
import { CandleStore } from './candle.store';
import { addDays, lastCompletedDay } from './ist';

const FIRST_DAY = '2017-01-02';

/** Keeps the app up to date: download new days, find new patterns, then let the bots act. */
@Injectable()
export class SyncService implements OnApplicationBootstrap {
  private readonly log = new Logger(SyncService.name);
  private current: Promise<void> | null = null;
  progress: string | null = null;
  problem: string | null = null;
  warnings: string[] = [];

  constructor(
    private readonly angel: AngelClient,
    private readonly candles: CandleStore,
    private readonly cases: CaseService,
    private readonly runner: BotRunner,
    private readonly journal: JournalService,
    private readonly backup: BackupService,
  ) {}

  onApplicationBootstrap(): void {
    void this.start();
  }

  @Cron('0 30 18 * * 1-5', { timeZone: 'Asia/Kolkata' })
  daily(): void {
    void this.start();
  }

  /** One update at a time. */
  start(): Promise<void> {
    this.current ??= this.update().finally(() => {
      this.current = null;
      this.progress = null;
    });
    return this.current;
  }

  private async update(): Promise<void> {
    try {
      if (this.angel.isConnected) await this.download();
      this.progress = 'Looking for patterns';
      await this.cases.refresh();
      this.checkGaps();
      this.journal.settle();
    } catch (error) {
      this.problem = 'The update stopped with an error. See the backend log.';
      this.log.error(
        'Update failed',
        error instanceof Error ? error.stack : String(error),
      );
      return;
    }
    // Not awaited: an AI account can take minutes, and must not block the next download.
    void this.runner.runAll();
    void this.backup.run();
  }

  private async download(): Promise<void> {
    const to = lastCompletedDay();
    const failed: string[] = [];
    this.problem = null;
    for (const [i, { symbol, token }] of this.candles.stocks.entries()) {
      const last = this.candles.lastDay(symbol);
      const from = last ? addDays(last, 1) : FIRST_DAY;
      if (from > to) continue;
      this.progress = `Downloading prices: ${i + 1} of ${this.candles.stocks.length}`;
      try {
        this.candles.add(
          symbol,
          await this.angel.dailyCandles(token, from, to),
        );
      } catch (error) {
        failed.push(symbol);
        this.log.warn(
          `${symbol}: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (error instanceof BrokerDisconnectedError) break;
      }
    }
    // The bots only move on when every stock has the day, so a gap can never skip a trade.
    const newest = this.candles.stocks
      .map((s) => this.candles.lastDay(s.symbol) ?? '')
      .sort()
      .at(-1);
    this.candles.save(failed.length === 0 && newest ? newest : undefined);
    if (failed.length)
      this.problem = `Prices are missing for ${failed.length} stock(s), such as ${failed[0]}. Try again.`;
  }

  /** A big fall with no split on record would look like a crash to the bots. */
  private checkGaps(): void {
    this.warnings = [];
    for (const symbol of this.candles.symbols()) {
      const { day, open, close } = this.candles.bars(symbol);
      for (let i = Math.max(1, day.length - 5); i < day.length; i++)
        if (
          uncoveredGap(close[i - 1], open[i]) &&
          !this.candles.hasActionOn(symbol, day[i])
        )
          this.warnings.push(
            `${symbol} opened ${Math.round(100 * (1 - open[i] / close[i - 1]))}% lower on ${day[i]}. If this was a split or bonus, add it to seed/corporate_actions.csv.`,
          );
    }
  }
}
