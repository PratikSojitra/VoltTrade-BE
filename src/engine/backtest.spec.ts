import {
  BacktestOptions,
  countWanted,
  randomEntryAverage,
  runBacktest,
  seededRandom,
  Series,
  shuffleBars,
  verdictOf,
} from './backtest';
import { detectPatterns } from './detect';
import { computeMetrics } from './metrics';
import { describeWithFixture, loadFixture, makeBars } from './testing/fixture';

const options = (changes: Partial<BacktestOptions> = {}): BacktestOptions => ({
  pattern: null,
  from: '2017-01-01',
  to: '2026-12-31',
  minScore: 55,
  holdBars: 20,
  costPct: 0.0025,
  ...changes,
});

describe('controls', () => {
  it('repeats the same random numbers', () => {
    const [a, b] = [seededRandom(5), seededRandom(5)];
    const values = Array.from({ length: 1000 }, a);
    expect(values).toEqual(Array.from({ length: 1000 }, b));
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(values.reduce((x, y) => x + y) / 1000).toBeCloseTo(0.5, 1);
  });
  it('shuffles days without changing the total move', () => {
    const bars = makeBars(
      Array.from(
        { length: 200 },
        (_, i) => 100 + 10 * Math.sin(i / 7) + i / 10,
      ),
    );
    const mixed = shuffleBars(bars, seededRandom(1));
    expect(mixed.close).toHaveLength(200);
    expect(mixed.close[0]).toBe(bars.close[0]);
    expect(mixed.close.at(-1)).toBeCloseTo(bars.close.at(-1)!, 6);
    expect(mixed.close).not.toEqual(bars.close);
    mixed.close.forEach((c, i) => {
      expect(mixed.low[i]).toBeLessThanOrEqual(c);
      expect(mixed.high[i]).toBeGreaterThanOrEqual(c);
    });
  });
  it('calls only a clear and profitable difference promising', () => {
    expect(verdictOf(99, 1, 0.1, 0)).toBe('TOO_FEW');
    expect(verdictOf(500, 0.2, 0.1, 0.05)).toBe('PROMISING');
    expect(verdictOf(500, 0.2, 0.1, 0.15)).toBe('NO_EDGE');
    expect(verdictOf(500, -0.1, 0.1, -0.5)).toBe('NO_EDGE');
  });
});

jest.setTimeout(60_000);
describeWithFixture('backtest on real prices', () => {
  let series: Series[];
  beforeAll(() => {
    series = [...loadFixture()].map(([symbol, bars]) => ({
      symbol,
      bars,
      detections: detectPatterns(bars),
    }));
  });

  it('repeats the numbers in document 02', () => {
    const o = options({ pattern: 'BULL_FLAG' });
    const trades = runBacktest(series, o);
    const m = computeMetrics(trades.map((t) => t.r));
    expect(countWanted(series, o)).toBe(854);
    expect(m.avgR).toBeCloseTo(-0.049, 2);
    expect(m.margin).toBeCloseTo(0.087, 2);
    const random = randomEntryAverage(series, trades, o, seededRandom(2));
    expect(random).toBeGreaterThan(m.avgR);
    expect(verdictOf(m.trades, m.avgR, m.margin, random)).toBe('NO_EDGE');
  });

  it('keeps to the date range, the score, and exit order', () => {
    const o = options({ from: '2024-01-01', to: '2024-12-31', minScore: 65 });
    const trades = runBacktest(series, o);
    expect(trades.length).toBeGreaterThan(20);
    for (const t of trades) {
      expect(t.day >= o.from && t.day <= o.to && t.matchScore >= 65).toBe(true);
      expect(t.entryDay > t.day && t.exitDay >= t.entryDay).toBe(true);
      // The exit price and R describe the same result.
      expect(
        (t.exit - t.entry - t.entry * o.costPct) / (t.entry - t.stop),
      ).toBeCloseTo(t.r, 9);
    }
    const exits = trades.map((t) => t.exitDay);
    expect(exits).toEqual([...exits].sort());
  });
});
