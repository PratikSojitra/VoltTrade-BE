import { aggregate } from './aggregate';
import { regularCandles, toTime } from './session';
import type { IntradayRow } from './session';

const row = (day: string, time: string, price = 100, volume = 10) =>
  [
    toTime(day, time),
    price,
    price + 1,
    price - 1,
    price,
    volume,
  ] as IntradayRow;
const times = (rows: IntradayRow[]) =>
  rows.map(([t]) => new Date((t + 19_800) * 1000).toISOString().slice(11, 16));
const later = toTime('2027-06-01', '12:00');

describe('regular trading', () => {
  it('knows Indian time', () => {
    expect(new Date(toTime('2026-12-24', '09:15') * 1000).toISOString()).toBe(
      '2026-12-24T03:45:00.000Z',
    );
  });
  it.each([
    ['an ordinary day', '2026-06-01', '15:25'],
    ['the last day before the closing auction', '2026-07-31', '15:25'],
    ['the first day with it', '2026-08-03', '15:10'],
    ['the last day with it', '2026-12-04', '15:10'],
    ['the first day after it', '2026-12-07', '15:25'],
  ])('ends at the right candle on %s', (_, day, last) => {
    const all = ['09:00', '09:10', '09:15', '15:10', '15:15', '15:25', '15:30'];
    const kept = regularCandles(
      all.map((t) => row(day, t)),
      later,
    );
    expect(times(kept)[0]).toBe('09:15');
    expect(times(kept).at(-1)).toBe(last);
  });
  it('drops candles without trades, and the one that is still running', () => {
    const day = '2026-12-24';
    const rows = [
      row(day, '09:15'),
      row(day, '09:20', 100, 0),
      row(day, '09:25'),
      row(day, '09:30'),
    ];
    const now = toTime(day, '09:34');
    expect(times(regularCandles(rows, now))).toEqual(['09:15', '09:25']);
  });
});

describe('larger candles', () => {
  const day = '2026-12-24';
  it('start at 09:15 and join open, high, low, close, and volume', () => {
    const rows: IntradayRow[] = [
      [toTime(day, '09:15'), 100, 105, 99, 104, 1],
      [toTime(day, '09:20'), 104, 110, 103, 109, 2],
      [toTime(day, '09:25'), 109, 109, 90, 95, 3],
      [toTime(day, '09:30'), 95, 96, 94, 96, 4],
    ];
    expect(aggregate(rows, 900)).toEqual([
      [toTime(day, '09:15'), 100, 110, 90, 95, 6],
      [toTime(day, '09:30'), 95, 96, 94, 96, 4],
    ]);
  });
  it('never join two days, and keep their time when the first candle is missing', () => {
    const rows = [
      row(day, '15:20'),
      row(day, '15:25'),
      row('2026-12-28', '09:25'),
    ];
    const hours = aggregate(rows, 3600);
    expect(times(hours)).toEqual(['15:15', '09:15']);
    expect(hours[0][5]).toBe(20);
  });
});
