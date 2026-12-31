import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AngelClient, BrokerDisconnectedError } from '../broker/angel.client';
import { BotRunner } from '../bot/bot.runner';
import { JournalService } from '../journal/journal.service';
import { CaseService } from '../training/case.service';
import { BackupService } from '../storage/backup.service';
import { firstUnexplained, uncoveredGap } from './adjustment';
import { CandleStore } from './candle.store';
import { addDays, lastCompletedDay } from './ist';
import type { Row } from './adjustment';

const FIRST_DAY = '2017-01-02';
/** Angel One itself has a problem when this many stocks in a row fail. */
const MAX_FAILS_IN_A_ROW = 3;
const STOPPED = 'The update stopped with an error. See the backend log.';

/** Keeps the app up to date: download new days, find new patterns, then let the bots act. */
@Injectable()
export class SyncService implements OnApplicationBootstrap {
  private readonly log = new Logger(SyncService.name);
  private current: Promise<void> | null = null;
  private again = false;
  private held: string[] = [];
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

  /** One update at a time. A request during an update gets one more, because the broker may have been connected since. */
  start(): Promise<void> {
    this.again = true;
    this.current ??= this.loop().finally(() => {
      this.current = null;
      this.progress = null;
    });
    return this.current;
  }

  private async loop(): Promise<void> {
    while (this.again) {
      this.again = false;
      await this.update();
    }
  }

  private async update(): Promise<void> {
    try {
      if (this.angel.isConnected) await this.download();
      this.progress = 'Looking for patterns';
      await this.cases.refresh();
      this.checkGaps();
      this.journal.settle();
      // It worked this time. A message about missing prices stays: only a download can solve that.
      if (this.problem === STOPPED) this.problem = null;
    } catch (error) {
      this.problem = STOPPED;
      this.log.error(
        'Update failed',
        error instanceof Error ? error.stack : String(error),
      );
      return;
    }
    // Not awaited: an AI account can take minutes, and must not block the next download.
    // Backed up now, in case the app is closed meanwhile, and again with the bots' new results.
    void this.backup.run();
    void this.runner.runAll().then(() => this.backup.run());
  }

  private async download(): Promise<void> {
    const to = lastCompletedDay();
    const { stocks } = this.candles;
    const failed: string[] = [];
    const onHold: string[] = [];
    let failsInARow = 0;
    this.problem = null;
    this.held = [];
    for (const [i, { symbol, token }] of stocks.entries()) {
      const last = this.candles.lastDay(symbol);
      const from = last ? addDays(last, 1) : FIRST_DAY;
      if (from > to) continue;
      this.progress = `Downloading prices: ${i + 1} of ${stocks.length}`;
      try {
        const rows = await this.angel.dailyCandles(token, from, to);
        if (this.addUntilGap(symbol, rows)) onHold.push(symbol);
        failsInARow = 0;
      } catch (error) {
        failed.push(symbol);
        failsInARow++;
        this.log.warn(
          `${symbol}: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (
          error instanceof BrokerDisconnectedError ||
          failsInARow === MAX_FAILS_IN_A_ROW
        ) {
          failed.push(...stocks.slice(i + 1).map((s) => s.symbol)); // not tried
          break;
        }
      }
    }
    this.candles.save(new Set([...failed, ...onHold]));
    if (failed.length)
      this.problem = `Prices are missing for ${failed.length} stock(s), such as ${failed[0]}. Try again.`;
  }

  /** Saves the rows before a huge jump and keeps the rest out, or the bots would trade a split as a crash. */
  private addUntilGap(symbol: string, rows: Row[]): boolean {
    const last = this.candles.lastRow(symbol);
    // Angel One returns history already adjusted for splits and bonuses; unadjust before storing so bars() does not divide twice.
    const fresh = this.candles.unadjust(
      symbol,
      rows.filter((r) => !last || r[0] > last[0]),
    );
    // In a first download the old jumps are history. The scanner skips them.
    const gap = last
      ? firstUnexplained(last, fresh, (day) =>
          this.candles.hasActionOn(symbol, day),
        )
      : -1;
    this.candles.add(symbol, gap < 0 ? fresh : fresh.slice(0, gap));
    if (gap < 0) return false;
    const [day, open] = fresh[gap];
    const change = Math.round(100 * (open / (fresh[gap - 1] ?? last!)[4] - 1));
    this.held.push(
      `${symbol} opened ${Math.abs(change)}% ${change < 0 ? 'lower' : 'higher'} on ${day}, so all bots wait at the day before. If this was a split or bonus, add it to seed/corporate_actions.csv. If the price really moved, add the day with factor 1. Then restart the app and update the prices.`,
    );
    return true;
  }

  /** A big fall with no split on record would look like a crash to the bots. */
  private checkGaps(): void {
    this.warnings = [...this.held];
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
