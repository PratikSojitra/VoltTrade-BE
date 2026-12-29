import type { Bars } from '../engine/types';

/** [day, open, high, low, close, volume], as the broker sent it. */
export type Row = [string, number, number, number, number, number];
export interface Action {
  exDate: string;
  factor: number;
}

/** How much later splits and bonuses divide the prices of `day`. */
export const factorAfter = (actions: Action[], day: string): number =>
  actions.reduce((f, a) => (a.exDate > day ? f * a.factor : f), 1);

/** Turns broker prices into prices that are comparable with today's. */
export function adjustedBars(rows: Row[], actions: Action[]): Bars {
  const bars: Bars = {
    day: [],
    open: [],
    high: [],
    low: [],
    close: [],
    volume: [],
  };
  for (const [day, open, high, low, close, volume] of rows) {
    const f = factorAfter(actions, day);
    bars.day.push(day);
    bars.open.push(open / f);
    bars.high.push(high / f);
    bars.low.push(low / f);
    bars.close.push(close / f);
    bars.volume.push(volume * f);
  }
  return bars;
}

/** The reverse, for a starting file whose prices were already adjusted. */
export const unadjust = (rows: Row[], actions: Action[]): Row[] =>
  rows.map(([day, o, h, l, c, v]) => {
    const f = factorAfter(actions, day);
    return [day, o * f, h * f, l * f, c * f, v / f];
  });

/** So large that a Nifty 50 stock hardly ever moves this much overnight without a split, bonus, or demerger. */
const HOLD_GAP = 0.18;

/** The index of the first new row that needs the owner's word first, or -1. `last` is the newest saved row. */
export const firstUnexplained = (
  last: Row,
  rows: Row[],
  hasActionOn: (day: string) => boolean,
): number =>
  rows.findIndex(([day, open], i) => {
    const before = (rows[i - 1] ?? last)[4];
    return Math.abs(open / before - 1) > HOLD_GAP && !hasActionOn(day);
  });

/** A stock that opens over 8% lower probably had a split or bonus that is not in the list yet. */
export const uncoveredGap = (previousClose: number, open: number): boolean =>
  open / previousClose - 1 < -0.08;
