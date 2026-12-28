export const PATTERNS = [
  'BULL_FLAG',
  'DOUBLE_BOTTOM',
  'CUP_HANDLE',
  'BREAKOUT_CONSOLIDATION',
] as const;
export type PatternType = (typeof PATTERNS)[number];

/** One array per field, oldest bar first. */
export interface Bars {
  day: string[];
  open: number[];
  high: number[];
  low: number[];
  close: number[];
  volume: number[];
}

export interface KeyPoint {
  label: string;
  index: number;
  price: number;
}

export interface Structure {
  level: number;
  stop: number;
  target: number;
  structureScore: number;
  keyPoints: KeyPoint[];
}

export interface EngineDetection {
  pattern: PatternType;
  triggerIndex: number;
  windowLength: number;
  matchScore: number;
  volumeRatio: number;
  level: number;
  stop: number;
  target: number;
  keyPoints: KeyPoint[];
}
