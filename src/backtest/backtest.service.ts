import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { rmSync } from 'fs';
import {
  BacktestOptions,
  BacktestTrade,
  countWanted,
  randomEntryAverage,
  runBacktest,
  seededRandom,
  Series,
  shuffleBars,
  Verdict,
  verdictOf,
} from '../engine/backtest';
import { ENGINE_VERSION } from '../engine/config';
import { detectPatterns } from '../engine/detect';
import { computeMetrics, Metrics } from '../engine/metrics';
import { CandleStore } from '../market/candle.store';
import { dataPath, readJson, writeJson } from '../storage/json-file';

export interface BacktestSummary {
  id: number;
  createdAt: string;
  engineVersion: string;
  options: BacktestOptions;
  metrics: Metrics;
  totalR: number;
  /** Average R of the same trades on random days. */
  randomAvgR: number;
  found: number;
  /** Patterns found in the same prices in random order, average of 3 tries. */
  foundInShuffled: number;
  verdict: Verdict;
}
export interface Backtest extends BacktestSummary {
  trades: BacktestTrade[];
}

const LIST = 'backtests/list.json';
const SHUFFLES = 3;
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

@Injectable()
export class BacktestService {
  private list = readJson<BacktestSummary[]>(LIST, []);
  private prepared: {
    through: string;
    real: Promise<Series[]>;
    shuffled: Promise<Series[]>[];
  } | null = null;

  constructor(private readonly candles: CandleStore) {}

  /** Finding patterns takes seconds, so it is done once per day of data and shared by all backtests. */
  private prepare() {
    const through = this.candles.completeThrough;
    if (!through)
      throw new UnprocessableEntityException(
        'There are no prices yet. Connect Angel One first.',
      );
    if (this.prepared?.through !== through) {
      const random = seededRandom(1);
      const scan = async (
        change: (bars: Series['bars']) => Series['bars'],
      ): Promise<Series[]> => {
        const series: Series[] = [];
        for (const symbol of this.candles.symbols()) {
          const bars = change(this.candles.bars(symbol));
          series.push({ symbol, bars, detections: detectPatterns(bars) });
          await pause();
        }
        return series;
      };
      const real = scan((bars) => bars);
      const shuffled: Promise<Series[]>[] = [];
      for (let k = 0; k < SHUFFLES; k++)
        // One after the other, so the random numbers are used in the same order every time.
        shuffled.push(
          (shuffled.at(-1) ?? real).then(() =>
            scan((bars) => shuffleBars(bars, random)),
          ),
        );
      this.prepared = { through, real, shuffled };
    }
    return this.prepared;
  }

  async run(options: BacktestOptions): Promise<Backtest> {
    const { real, shuffled } = this.prepare();
    const series = await real;
    const days = series
      .flatMap(({ bars }) => [bars.day[0], bars.day.at(-1)!])
      .sort();
    if (options.to < days[0] || options.from > days.at(-1)!)
      throw new UnprocessableEntityException(
        `There are prices only from ${days[0]} to ${days.at(-1)}`,
      );
    const trades = runBacktest(series, options);
    const metrics = computeMetrics(trades.map((t) => t.r));
    const randomAvgR = randomEntryAverage(
      series,
      trades,
      options,
      seededRandom(2),
    );
    const counts = (await Promise.all(shuffled)).map((s) =>
      countWanted(s, options),
    );
    const summary: BacktestSummary = {
      id: Math.max(0, ...this.list.map((b) => b.id)) + 1,
      createdAt: new Date().toISOString(),
      engineVersion: ENGINE_VERSION,
      options,
      metrics,
      totalR: trades.reduce((sum, t) => sum + t.r, 0),
      randomAvgR,
      found: countWanted(series, options),
      foundInShuffled: Math.round(counts.reduce((a, b) => a + b, 0) / SHUFFLES),
      verdict: verdictOf(
        metrics.trades,
        metrics.avgR,
        metrics.margin,
        randomAvgR,
      ),
    };
    const result = { ...summary, trades };
    writeJson(`backtests/${summary.id}.json`, result);
    this.list.push(summary);
    writeJson(LIST, this.list);
    return result;
  }

  all(): BacktestSummary[] {
    return [...this.list].reverse();
  }

  get(id: number): Backtest {
    this.find(id);
    return readJson<Backtest | null>(`backtests/${id}.json`, null)!;
  }

  remove(id: number): void {
    this.find(id);
    this.list = this.list.filter((b) => b.id !== id);
    writeJson(LIST, this.list);
    rmSync(dataPath(`backtests/${id}.json`), { force: true });
  }

  private find(id: number): void {
    if (!this.list.some((b) => b.id === id))
      throw new NotFoundException('That backtest does not exist');
  }
}
