import { RESAMPLE_POINTS, zscore } from './math';
import type { PatternType } from './types';

export const ENGINE_VERSION = '1.0.0';

/** STRICT is the scanner. LOOSE keeps every shape that passes the structure rules, so the model has more to learn from. */
export interface EngineConfig {
  cosineMin: Record<PatternType, number>;
  dtwMax: Record<PatternType, number>;
  widthMax: number;
  minScore: number;
}

export const STRICT: EngineConfig = {
  cosineMin: {
    BULL_FLAG: 0.8,
    DOUBLE_BOTTOM: 0.6,
    CUP_HANDLE: 0.8,
    BREAKOUT_CONSOLIDATION: -1,
  },
  dtwMax: {
    BULL_FLAG: 0.5,
    DOUBLE_BOTTOM: 0.7,
    CUP_HANDLE: 0.5,
    BREAKOUT_CONSOLIDATION: 9,
  },
  widthMax: 0.8,
  minScore: 55,
};

export const LOOSE: EngineConfig = {
  cosineMin: {
    BULL_FLAG: -1,
    DOUBLE_BOTTOM: -1,
    CUP_HANDLE: -1,
    BREAKOUT_CONSOLIDATION: -1,
  },
  dtwMax: {
    BULL_FLAG: 9,
    DOUBLE_BOTTOM: 9,
    CUP_HANDLE: 9,
    BREAKOUT_CONSOLIDATION: 9,
  },
  widthMax: 9,
  minScore: 0,
};

export const WINDOWS: Record<PatternType, number[]> = {
  BULL_FLAG: [20, 30, 40],
  DOUBLE_BOTTOM: [30, 45, 60, 90],
  CUP_HANDLE: [60, 90, 120],
  BREAKOUT_CONSOLIDATION: [20, 30, 40],
};

type Point = [number, number];

/** Points joined by straight lines, read at 64 even steps, then z-scored. */
function template(points: Point[]): number[] {
  const steps = Array.from({ length: RESAMPLE_POINTS }, (_, i) => {
    const x = i / (RESAMPLE_POINTS - 1);
    let k = 0;
    while (k < points.length - 2 && x > points[k + 1][0]) k++;
    const [a, b] = [points[k], points[k + 1]];
    return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
  });
  return zscore(steps)!;
}

const cup = Array.from({ length: 17 }, (_, i): Point => {
  const u = i / 16;
  return [u * 0.8, (2 * u - 1) ** 2];
});

/** No template for a flat range: its shape is only noise. */
export const TEMPLATES: Record<PatternType, number[][] | null> = {
  BULL_FLAG: [
    template([
      [0, 0],
      [0.45, 1],
      [1, 0.7],
    ]),
    template([
      [0, 0.1],
      [0.25, 0],
      [0.6, 1],
      [1, 0.75],
    ]),
  ],
  DOUBLE_BOTTOM: [
    template([
      [0, 1],
      [0.25, 0],
      [0.5, 0.65],
      [0.75, 0],
      [1, 0.65],
    ]),
    template([
      [0, 0.8],
      [0.2, 0],
      [0.45, 0.7],
      [0.7, 0.05],
      [1, 0.7],
    ]),
  ],
  CUP_HANDLE: [template([...cup, [0.9, 0.7], [1, 0.92]])],
  BREAKOUT_CONSOLIDATION: null,
};
