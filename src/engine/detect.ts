import { EngineConfig, STRICT, TEMPLATES, WINDOWS } from './config';
import {
  clamp01,
  cosine,
  dtw,
  median,
  resample,
  wilderAtr,
  zscore,
} from './math';
import { RULES } from './rules';
import { Bars, EngineDetection, PATTERNS, PatternType } from './types';

const FIRST_TRIGGER = 130;
const COOLDOWN_BARS = 10;
/** Splits missing from the list, and demergers, show up as gaps this large. */
const MAX_GAP = 0.18;

/** Finds every breakout from a known shape. A trigger at bar t uses only bars up to t. */
export function detectPatterns(
  bars: Bars,
  config: EngineConfig = STRICT,
): EngineDetection[] {
  const { open, high, low, close } = bars;
  const atr = wilderAtr(high, low, close);
  const lastGap = lastGapIndexes(open, close);
  const found: EngineDetection[] = [];
  const lastReported: Partial<Record<PatternType, number>> = {};

  for (let t = FIRST_TRIGGER; t < close.length; t++) {
    for (const pattern of PATTERNS) {
      let best: EngineDetection | null = null;
      for (const length of WINDOWS[pattern]) {
        const start = t - length;
        if (start < 15 || lastGap[t] >= start) continue;
        const match = matchWindow(bars, pattern, start, t, atr[t - 1], config);
        if (match && (!best || match.matchScore > best.matchScore))
          best = match;
      }
      if (!best || best.matchScore < config.minScore) continue;
      if (t - (lastReported[pattern] ?? -99) <= COOLDOWN_BARS) continue;
      lastReported[pattern] = t;
      found.push(best);
    }
  }
  return found;
}

/** For each bar, the index of the latest bar so far that opened with a huge gap, or -1. */
function lastGapIndexes(open: number[], close: number[]): Int32Array {
  const result = new Int32Array(open.length).fill(-1);
  for (let i = 1; i < open.length; i++)
    result[i] =
      Math.abs(open[i] / close[i - 1] - 1) > MAX_GAP ? i : result[i - 1];
  return result;
}

function matchWindow(
  bars: Bars,
  pattern: PatternType,
  start: number,
  t: number,
  atr: number,
  config: EngineConfig,
): EngineDetection | null {
  const { close, volume } = bars;
  const shape = RULES[pattern](bars, start, t, atr, config.widthMax);
  if (!shape) return null;
  const breaksOut = close[t] > shape.level && close[t - 1] <= shape.level;
  if (!breaksOut || close[t] - shape.level > 1.5 * atr) return null;

  let shapeScore = shape.structureScore;
  const templates = TEMPLATES[pattern];
  if (templates) {
    const vector = zscore(resample(close.slice(start, t)));
    if (!vector) return null;
    const similarity = Math.max(...templates.map((x) => cosine(vector, x)));
    if (similarity < config.cosineMin[pattern]) return null;
    const distance = Math.min(...templates.map((x) => dtw(vector, x)));
    if (distance > config.dtwMax[pattern]) return null;
    shapeScore =
      0.5 * clamp01((similarity - 0.7) / 0.3) +
      0.5 * clamp01(1 - distance / 0.7);
  }

  const volumeRatio = volume[t] / (median(volume.slice(t - 20, t)) || 1);
  const volumeScore = clamp01((volumeRatio - 0.8) / 1.2);
  return {
    pattern,
    triggerIndex: t,
    windowLength: t - start,
    matchScore:
      100 * (0.5 * shapeScore + 0.3 * shape.structureScore + 0.2 * volumeScore),
    volumeRatio,
    level: shape.level,
    stop: shape.stop,
    target: shape.target,
    keyPoints: shape.keyPoints,
  };
}
