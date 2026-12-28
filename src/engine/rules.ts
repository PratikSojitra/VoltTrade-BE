import { clamp01, highestIndex, lowestIndex } from './math';
import type { Bars, PatternType, Structure } from './types';

/** Checks one window, bars start..t-1. `atr` is the average range at t-1. Returns null if the shape is wrong. */
export type Rule = (
  bars: Bars,
  start: number,
  t: number,
  atr: number,
  widthMax: number,
) => Structure | null;

const at = (start: number, t: number) => (x: number) =>
  start + Math.floor(x * (t - start));

export const bullFlag: Rule = ({ high, low }, start, t, atr) => {
  const f = at(start, t);
  const pole = highestIndex(high, start, t - 1);
  if (pole < f(0.25) || pole > f(0.75)) return null;
  const base = lowestIndex(low, start, pole);
  const flagLow = lowestIndex(low, pole + 1, t - 1);
  const height = high[pole] - low[base];
  const retrace = (high[pole] - low[flagLow]) / height;
  if (height < 4 * atr || retrace < 0.1 || retrace > 0.5) return null;
  const level = high[highestIndex(high, Math.max(pole + 1, t - 5), t - 1)];
  return {
    level,
    stop: low[flagLow],
    target: level + height,
    structureScore: clamp01(1 - Math.abs(retrace - 0.3) / 0.4),
    keyPoints: [
      { label: 'base', index: base, price: low[base] },
      { label: 'pole', index: pole, price: high[pole] },
      { label: 'flagLow', index: flagLow, price: low[flagLow] },
    ],
  };
};

export const doubleBottom: Rule = ({ high, low }, start, t, atr) => {
  const f = at(start, t);
  const low1 = lowestIndex(low, f(0.1), f(0.5) - 1);
  const low2 = lowestIndex(low, f(0.5), f(0.9) - 1);
  if (low2 - low1 < 0.25 * (t - start)) return null;
  const neck = highestIndex(high, low1, low2);
  const bottom = Math.min(low[low1], low[low2]);
  const height = high[neck] - bottom;
  const difference = Math.abs(low[low1] - low[low2]) / height;
  if (height < 3 * atr || difference > 0.25) return null;
  // A double bottom must follow a fall.
  if (high[highestIndex(high, start, low1)] < bottom + height * 0.8)
    return null;
  return {
    level: high[neck],
    stop: bottom,
    target: high[neck] + height,
    structureScore: clamp01(1 - (difference / 0.25) * 0.5),
    keyPoints: [
      { label: 'low1', index: low1, price: low[low1] },
      { label: 'neck', index: neck, price: high[neck] },
      { label: 'low2', index: low2, price: low[low2] },
    ],
  };
};

export const cupHandle: Rule = ({ high, low }, start, t, atr) => {
  const f = at(start, t);
  const rim1 = highestIndex(high, start, f(0.2));
  const cupLow = lowestIndex(low, f(0.2), f(0.7));
  const rim2 = highestIndex(high, f(0.6), f(0.92));
  const depth = Math.min(high[rim1], high[rim2]) - low[cupLow];
  if (depth < 4 * atr || cupLow <= rim1 || rim2 <= cupLow) return null;
  const handleLow = lowestIndex(low, rim2, t - 1);
  const difference = Math.abs(high[rim1] - high[rim2]) / depth;
  const handle = (high[rim2] - low[handleLow]) / depth;
  if (difference > 0.25 || handle > 0.5 || handle < 0.08) return null;
  return {
    level: high[rim2],
    stop: low[handleLow],
    target: high[rim2] + depth,
    structureScore: clamp01(
      1 - (difference / 0.25) * 0.5 - Math.max(0, handle - 0.33),
    ),
    keyPoints: [
      { label: 'rim1', index: rim1, price: high[rim1] },
      { label: 'cupLow', index: cupLow, price: low[cupLow] },
      { label: 'rim2', index: rim2, price: high[rim2] },
      { label: 'handleLow', index: handleLow, price: low[handleLow] },
    ],
  };
};

export const consolidation: Rule = (
  { high, low, close },
  start,
  t,
  atr,
  widthMax,
) => {
  const topIndex = highestIndex(high, start, t - 1);
  const floorIndex = lowestIndex(low, start, t - 1);
  const top = high[topIndex];
  const floor = low[floorIndex];
  const height = top - floor;
  const width = height / (atr * Math.sqrt(t - start));
  if (width > widthMax) return null;
  // Touches of one edge count only when they are 3 or more bars apart.
  let topTouches = 0;
  let floorTouches = 0;
  let lastTop = -9;
  let lastFloor = -9;
  for (let q = start; q < t; q++) {
    if (high[q] > top - 0.2 * height && q - lastTop >= 3) {
      topTouches++;
      lastTop = q;
    }
    if (low[q] < floor + 0.2 * height && q - lastFloor >= 3) {
      floorTouches++;
      lastFloor = q;
    }
  }
  if (topTouches < 2 || floorTouches < 2) return null;
  if (Math.abs(close[t - 1] - close[start]) / height > 0.6) return null;
  return {
    level: top,
    stop: floor,
    target: top + height,
    structureScore: clamp01(1 - (width / widthMax) * 0.5),
    keyPoints: [
      { label: 'top', index: topIndex, price: top },
      { label: 'floor', index: floorIndex, price: floor },
    ],
  };
};

export const RULES: Record<PatternType, Rule> = {
  BULL_FLAG: bullFlag,
  DOUBLE_BOTTOM: doubleBottom,
  CUP_HANDLE: cupHandle,
  BREAKOUT_CONSOLIDATION: consolidation,
};
