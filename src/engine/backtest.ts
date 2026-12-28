import { ExitReason, simulateExit } from './exit';
import { mean } from './math';
import type { Bars, EngineDetection, PatternType } from './types';

export interface Series {
  symbol: string;
  bars: Bars;
  detections: EngineDetection[];
}
export interface BacktestOptions {
  /** null tests all patterns together. */
  pattern: PatternType | null;
  from: string;
  to: string;
  minScore: number;
  holdBars: number;
  costPct: number;
}
export interface BacktestTrade {
  symbol: string;
  pattern: PatternType;
  day: string;
  entryDay: string;
  exitDay: string;
  entry: number;
  stop: number;
  target: number;
  exit: number;
  matchScore: number;
  reason: ExitReason;
  r: number;
}

const isWanted = (
  d: EngineDetection,
  day: string,
  o: BacktestOptions,
): boolean =>
  day >= o.from &&
  day <= o.to &&
  d.matchScore >= o.minScore &&
  (o.pattern === null || d.pattern === o.pattern);

/** Every pattern in the range as a trade, in exit order. Trades that are not finished when the data ends are left out. */
export function runBacktest(
  series: Series[],
  o: BacktestOptions,
): BacktestTrade[] {
  const trades: BacktestTrade[] = [];
  for (const { symbol, bars, detections } of series)
    for (const d of detections) {
      const t = d.triggerIndex;
      if (!isWanted(d, bars.day[t], o)) continue;
      const result = simulateExit(
        bars,
        t,
        d.stop,
        d.target,
        o.holdBars,
        o.costPct,
      );
      if (result === null || result === 'skipped') continue;
      const entry = bars.open[t + 1];
      trades.push({
        symbol,
        pattern: d.pattern,
        day: bars.day[t],
        entryDay: bars.day[t + 1],
        exitDay: bars.day[result.exitIndex],
        entry,
        stop: d.stop,
        target: d.target,
        exit: result.r * (entry - d.stop) + entry * (1 + o.costPct),
        matchScore: d.matchScore,
        reason: result.reason,
        r: result.r,
      });
    }
  return trades.sort((a, b) =>
    a.exitDay === b.exitDay
      ? a.symbol < b.symbol
        ? -1
        : a.symbol > b.symbol
          ? 1
          : 0
      : a.exitDay < b.exitDay
        ? -1
        : 1,
  );
}

/** Random numbers that are the same on every run. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** The same daily moves in random order. Real patterns are gone; any that are found are accidents. */
export function shuffleBars(bars: Bars, random: () => number): Bars {
  const order = Array.from({ length: bars.close.length - 1 }, (_, i) => i + 1);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const out: Bars = {
    day: bars.day,
    open: [bars.open[0]],
    high: [bars.high[0]],
    low: [bars.low[0]],
    close: [bars.close[0]],
    volume: [bars.volume[0]],
  };
  for (const i of order) {
    const scale = out.close.at(-1)! / bars.close[i - 1];
    out.open.push(bars.open[i] * scale);
    out.high.push(bars.high[i] * scale);
    out.low.push(bars.low[i] * scale);
    out.close.push(bars.close[i] * scale);
    out.volume.push(bars.volume[i]);
  }
  return out;
}

const TRIES_PER_TRADE = 5;
/** Buys the same stocks on random days, with the same distance to stop and target. Returns the average R. */
export function randomEntryAverage(
  series: Series[],
  trades: BacktestTrade[],
  o: BacktestOptions,
  random: () => number,
): number {
  const bySymbol = new Map(series.map((s) => [s.symbol, s.bars]));
  const values: number[] = [];
  for (const trade of trades) {
    const bars = bySymbol.get(trade.symbol)!;
    const first = Math.max(
      130,
      bars.day.findIndex((d) => d >= o.from),
    );
    const last = Math.min(
      bars.day.findLastIndex((d) => d <= o.to),
      bars.day.length - 1 - o.holdBars,
    );
    if (last < first) continue;
    for (let k = 0; k < TRIES_PER_TRADE; k++) {
      const t = first + Math.floor(random() * (last - first + 1));
      const scale = bars.open[t + 1] / trade.entry;
      const result = simulateExit(
        bars,
        t,
        trade.stop * scale,
        trade.target * scale,
        o.holdBars,
        o.costPct,
      );
      if (result !== null && result !== 'skipped') values.push(result.r);
    }
  }
  return mean(values);
}

export const countWanted = (series: Series[], o: BacktestOptions): number =>
  series.reduce(
    (n, s) =>
      n +
      s.detections.filter((d) => isWanted(d, s.bars.day[d.triggerIndex], o))
        .length,
    0,
  );

export type Verdict = 'TOO_FEW' | 'NO_EDGE' | 'PROMISING';
/** Promising means profitable, and better than random entries by more than chance explains. */
export const verdictOf = (
  trades: number,
  avgR: number,
  margin: number,
  randomAvgR: number,
): Verdict =>
  trades < 100
    ? 'TOO_FEW'
    : avgR > 0 && avgR - randomAvgR > margin
      ? 'PROMISING'
      : 'NO_EDGE';
