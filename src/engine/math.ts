export const RESAMPLE_POINTS = 64;
const DTW_BAND = 6;

export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

export const mean = (values: number[]): number =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;

export function deviation(values: number[]): number {
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
}

/** Upper median: the 11th smallest of 20 values. */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

export function resample(values: number[], n = RESAMPLE_POINTS): number[] {
  return Array.from({ length: n }, (_, i) => {
    const x = (i * (values.length - 1)) / (n - 1);
    const j = Math.min(Math.floor(x), values.length - 2);
    return values[j] + (values[j + 1] - values[j]) * (x - j);
  });
}

export function zscore(values: number[]): number[] | null {
  const m = mean(values);
  const s = deviation(values);
  return s < 1e-9 ? null : values.map((v) => (v - m) / s);
}

/** Cosine similarity of two z-scored vectors. */
export function cosine(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum / a.length;
}

/** Dynamic time warping distance: how far apart two shapes are when small stretches are allowed. */
export function dtw(a: number[], b: number[], band = DTW_BAND): number {
  const n = a.length;
  let previous = new Float64Array(n + 1).fill(1e9);
  let current = new Float64Array(n + 1);
  previous[0] = 0;
  for (let i = 1; i <= n; i++) {
    current.fill(1e9);
    for (let j = Math.max(1, i - band); j <= Math.min(n, i + band); j++) {
      const cost = (a[i - 1] - b[j - 1]) ** 2;
      current[j] =
        cost + Math.min(previous[j], current[j - 1], previous[j - 1]);
    }
    [previous, current] = [current, previous];
  }
  return Math.sqrt(previous[n] / n);
}

export function wilderAtr(
  high: number[],
  low: number[],
  close: number[],
  period = 14,
): Float64Array {
  const atr = new Float64Array(close.length);
  let value = 0;
  for (let i = 1; i < close.length; i++) {
    const range = trueRange(high, low, close, i);
    value =
      i <= period
        ? value + range / period
        : (value * (period - 1) + range) / period;
    atr[i] = value;
  }
  return atr;
}

export function trueRange(
  high: number[],
  low: number[],
  close: number[],
  i: number,
): number {
  return Math.max(
    high[i] - low[i],
    Math.abs(high[i] - close[i - 1]),
    Math.abs(low[i] - close[i - 1]),
  );
}

/** Index of the highest bar in from..to, both included. The first bar wins a tie. */
export function highestIndex(high: number[], from: number, to: number): number {
  let best = from;
  for (let i = from; i <= to; i++) if (high[i] > high[best]) best = i;
  return best;
}

export function lowestIndex(low: number[], from: number, to: number): number {
  let best = from;
  for (let i = from; i <= to; i++) if (low[i] < low[best]) best = i;
  return best;
}
