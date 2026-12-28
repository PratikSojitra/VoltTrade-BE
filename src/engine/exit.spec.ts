import { simulateExit } from './exit';
import { computeMetrics } from './metrics';
import { positionSize } from './sizing';
import type { Bars } from './types';

/** Signal on bar 0, entry at the open of bar 1. Each bar is [open, high, low, close]. */
const bars = (...rows: [number, number, number, number][]): Bars => {
  const all: typeof rows = [[100, 100, 100, 100], ...rows];
  return {
    day: all.map((_, i) => `d${i}`),
    open: all.map((r) => r[0]),
    high: all.map((r) => r[1]),
    low: all.map((r) => r[2]),
    close: all.map((r) => r[3]),
    volume: all.map(() => 1),
  };
};
const quiet: [number, number, number, number] = [100, 101, 99, 100];
const run = (b: Bars, cost = 0) => simulateExit(b, 0, 95, 110, 2, cost);

describe('simulateExit: entry 100, stop 95, target 110', () => {
  it('wins 2R at the target', () => {
    expect(run(bars(quiet, [100, 111, 99, 105]))).toMatchObject({
      r: 2,
      reason: 'TARGET',
      exitIndex: 2,
    });
  });
  it('loses 1R at the stop', () => {
    expect(run(bars(quiet, [100, 101, 94, 95]))).toMatchObject({
      r: -1,
      reason: 'STOP',
    });
  });
  it('counts a bar that touches both as a loss', () => {
    expect(run(bars([100, 112, 94, 100], quiet))).toMatchObject({ r: -1 });
  });
  it('exits at the open after a gap', () => {
    expect(run(bars(quiet, [90, 92, 88, 91]))).toMatchObject({ r: -2 });
    expect(run(bars(quiet, [115, 116, 114, 115]))).toMatchObject({ r: 3 });
  });
  it('exits at the close when time runs out', () => {
    expect(run(bars(quiet, [100, 104, 99, 102.5]))).toMatchObject({
      r: 0.5,
      reason: 'TIMEOUT',
    });
  });
  it('waits for all bars, even after an early exit', () => {
    expect(run(bars([100, 101, 94, 95]))).toBeNull();
  });
  it('skips an open beyond the stop or target', () => {
    expect(run(bars([94, 96, 93, 95], quiet))).toBe('skipped');
    expect(run(bars([110, 112, 109, 111], quiet))).toBe('skipped');
  });
  it('reaches a target that is off only by rounding noise', () => {
    const b = bars(quiet, [100, 110, 99, 105]);
    expect(simulateExit(b, 0, 95, 110 * (1 + 1e-15), 2, 0)).toMatchObject({
      reason: 'TARGET',
    });
  });
  it('takes costs off the result', () => {
    expect(run(bars(quiet, [100, 111, 99, 105]), 0.01)).toMatchObject({
      r: 1.8,
    });
  });
});

describe('computeMetrics', () => {
  it('summarises trades in order', () => {
    expect(computeMetrics([2, -1, -1, 1])).toMatchObject({
      trades: 4,
      winRate: 0.5,
      avgR: 0.25,
      maxFallR: 2,
    });
  });
  it('gives zeros, not NaN, for no trades', () => {
    expect(computeMetrics([])).toEqual({
      trades: 0,
      winRate: 0,
      avgR: 0,
      margin: 0,
      maxFallR: 0,
    });
  });
});

describe('positionSize with 10 lakh and 1% risk', () => {
  const size = (entry: number, stop: number, cash = 1_000_000) =>
    positionSize(1_000_000, cash, entry, stop, 1);
  it('risks 1% of the account', () => expect(size(100, 90)).toBe(1000));
  it('caps one position at 20%', () => expect(size(100, 99)).toBe(2000));
  it('never spends more than the cash', () =>
    expect(size(100, 90, 50_000)).toBe(500));
  it('buys nothing at or below the stop', () => expect(size(90, 90)).toBe(0));
});
