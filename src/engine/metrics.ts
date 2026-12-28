import { deviation, mean } from './math';

export interface Metrics {
  trades: number;
  winRate: number;
  avgR: number;
  margin: number;
  maxFallR: number;
}

/** `rValues` must be in exit order. `margin` is the 95% margin of the average. */
export function computeMetrics(rValues: number[]): Metrics {
  let total = 0;
  let peak = 0;
  let maxFallR = 0;
  for (const r of rValues) {
    total += r;
    peak = Math.max(peak, total);
    maxFallR = Math.max(maxFallR, peak - total);
  }
  const n = rValues.length;
  return {
    trades: n,
    winRate: n ? rValues.filter((r) => r > 0).length / n : 0,
    avgR: mean(rValues),
    margin: n ? (1.96 * deviation(rValues)) / Math.sqrt(n) : 0,
    maxFallR,
  };
}
