import { mean, trueRange } from './math';
import { Bars, EngineDetection, PATTERNS } from './types';

export const FEATURE_NAMES = [
  ...PATTERNS.map((p) => `is_${p.toLowerCase()}`),
  'match_score',
  'volume_ratio_log',
  'window_length',
  'atr_pct',
  'stop_distance',
  'reward_to_risk_log',
  'vs_50_day_average',
  'vs_200_day_average',
  'vs_1_year_high',
  'return_5_days',
  'return_20_days',
  'return_60_days',
  'market_share_above_50_day',
  'market_return_20_days',
  'market_return_60_days',
  'close_position_in_range',
];

export interface MarketDay {
  above50: number;
  return20: number;
  return60: number;
}

const average = (values: number[], end: number, n: number): number => {
  let sum = 0;
  for (let i = end - n + 1; i <= end; i++) sum += values[i];
  return sum / n;
};

/** The mood of all stocks together on each day: equal-weight index and share above the 50-day average. */
export function marketDays(series: Bars[]): Map<string, MarketDay> {
  const days = [...new Set(series.flatMap((b) => b.day))].sort();
  const indexes = series.map((b) => new Map(b.day.map((d, i) => [d, i])));
  const result = new Map<string, MarketDay>();
  const levels: number[] = [];
  let level = 1;
  for (const day of days) {
    const returns: number[] = [];
    let above = 0;
    series.forEach(({ close }, s) => {
      const i = indexes[s].get(day);
      if (i === undefined || i < 50) return;
      returns.push(Math.max(-0.2, Math.min(0.2, close[i] / close[i - 1] - 1)));
      if (close[i] > average(close, i, 50)) above++;
    });
    level *= 1 + mean(returns);
    levels.push(level);
    const k = levels.length - 1;
    result.set(day, {
      above50: returns.length ? above / returns.length : 0.5,
      return20: k >= 20 ? level / levels[k - 20] - 1 : 0,
      return60: k >= 60 ? level / levels[k - 60] - 1 : 0,
    });
  }
  return result;
}

/** The 20 numbers the trained model sees. All are known at the close of the trigger bar. */
export function candidateFeatures(
  bars: Bars,
  d: EngineDetection,
  market: MarketDay,
): number[] {
  const { high, low, close } = bars;
  const t = d.triggerIndex;
  const price = close[t];
  let atr = 0;
  for (let i = t - 13; i <= t; i++) atr += trueRange(high, low, close, i) / 14;
  let yearHigh = 0;
  for (let i = Math.max(0, t - 250); i <= t; i++)
    yearHigh = Math.max(yearHigh, high[i]);
  const reward = (d.target - price) / (price - d.stop) + 1e-3;
  const values = [
    ...PATTERNS.map((p) => (p === d.pattern ? 1 : 0)),
    d.matchScore / 100,
    Math.log(Math.max(0.1, Math.min(10, d.volumeRatio))),
    d.windowLength / 60,
    (atr / price) * 50,
    ((price - d.stop) / price) * 20,
    Math.log(reward > 0 ? reward : 1e-3),
    (price / average(close, t, 50) - 1) * 10,
    (price / average(close, t, Math.min(200, t + 1)) - 1) * 5,
    (price / yearHigh - 1) * 5,
    (price / close[t - 5] - 1) * 10,
    (price / close[t - 20] - 1) * 5,
    (price / close[t - 60] - 1) * 3,
    market.above50,
    market.return20 * 10,
    market.return60 * 5,
    (price - low[t]) / (high[t] - low[t] || 1),
  ];
  return values.map((v) => Math.max(-8, Math.min(8, v)));
}
