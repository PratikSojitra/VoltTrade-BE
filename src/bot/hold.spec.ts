import { CandleStore } from '../market/candle.store';
import { holdValues } from './hold';

it('buys only members of that day, at the next open, and carries prices over missing days', () => {
  const days = ['d1', 'd2', 'd3', 'd4'];
  const data: Record<
    string,
    { day: string[]; open: number[]; close: number[] }
  > = {
    OLD: { day: days, open: [1, 100, 0, 0], close: [1, 110, 120, 130] },
    GAP: { day: ['d1', 'd2', 'd4'], open: [1, 50, 0], close: [1, 50, 60] },
    NEW: { day: days, open: [1, 10, 0, 0], close: [1, 1000, 1000, 1000] },
  };
  const candles = {
    stocks: [
      { symbol: 'OLD', joined: 'd0' },
      { symbol: 'GAP', joined: 'd1' },
      { symbol: 'NEW', joined: 'd3' },
    ],
    tradingDaysAfter: (d: string) => days.filter((x) => x > d),
    indexOf: (s: string, d: string) => {
      const i = data[s].day.indexOf(d);
      return i < 0 ? undefined : i;
    },
    bars: (s: string) => data[s],
  } as unknown as CandleStore;
  const values = holdValues(candles, 'd1', 1000, 'd4').map(([d, v]) => [
    d,
    v / (1 - 0.00125),
  ]);
  // 5 shares of OLD at 100 and 10 of GAP at 50. NEW joined later, so its rise does not count.
  expect(values.map(([d]) => d)).toEqual(['d2', 'd3', 'd4']);
  [5 * 110 + 500, 5 * 120 + 500, 5 * 130 + 600].forEach((v, i) =>
    expect(values[i][1]).toBeCloseTo(v),
  );
  expect(holdValues(candles, 'd4', 1000, 'd4')).toEqual([]);
});
