import {
  adjustedBars,
  factorAfter,
  firstUnexplained,
  Row,
  unadjust,
  uncoveredGap,
} from './adjustment';
import { readAction } from './candle.store';
import { addDays, lastCompletedDay } from './ist';

const actions = [
  { exDate: '2017-09-07', factor: 2 },
  { exDate: '2024-10-28', factor: 2 },
];

describe('splits and bonuses', () => {
  it('counts only actions after the day', () => {
    const f = ['2017-09-06', '2017-09-07', '2024-10-27', '2024-10-28'].map(
      (d) => factorAfter(actions, d),
    );
    expect(f).toEqual([4, 2, 2, 1]);
  });
  it('halves the price and doubles the volume before a 1:1 bonus', () => {
    const rows: Row[] = [
      ['2024-10-25', 1000, 1010, 990, 1000, 10],
      ['2024-10-28', 500, 505, 495, 500, 20],
    ];
    const bars = adjustedBars(rows, actions);
    expect(bars.close).toEqual([500, 500]);
    expect(bars.volume).toEqual([20, 20]);
    const back = unadjust([['2024-10-25', 500, 505, 495, 500, 20]], actions);
    expect(back[0]).toEqual(['2024-10-25', 1000, 1010, 990, 1000, 10]);
  });
  it('finds the first jump that needs an explanation', () => {
    const last: Row = ['2027-01-01', 1000, 1010, 990, 1000, 10];
    const rows: Row[] = [
      ['2027-01-04', 1001, 1010, 990, 1000, 10],
      ['2027-01-05', 500, 505, 495, 500, 20],
      ['2027-01-06', 501, 505, 495, 500, 20],
    ];
    expect(firstUnexplained(last, rows, () => false)).toBe(1);
    expect(firstUnexplained(last, rows, (d) => d === '2027-01-05')).toBe(-1);
    expect(firstUnexplained(last, rows.slice(1), () => false)).toBe(0);
    expect(firstUnexplained(last, [], () => false)).toBe(-1);
  });
  it('rejects a wrong line in the split list', () => {
    expect(readAction(['TCS', '2027-01-05', '2'])).toEqual({
      exDate: '2027-01-05',
      factor: 2,
    });
    for (const line of [
      ['TCS', '2027-01-05', ''],
      ['TCS', '2027-01-05', '0'],
      ['TCS', '2027-01-05', 'two'],
      ['TCS', '05-01-2027', '2'],
      ['TCS', '2027-13-05', '2'],
      ['', '2027-01-05', '2'],
      ['TCS'],
    ])
      expect(() => readAction(line)).toThrow('corporate_actions.csv');
  });
  it('flags a fall that looks like a missing split', () => {
    expect(uncoveredGap(1000, 910)).toBe(true);
    expect(uncoveredGap(1000, 930)).toBe(false);
  });
});

describe('days in India', () => {
  it('trusts today only from 18:00 IST', () => {
    expect(lastCompletedDay(new Date('2026-12-28T12:29:00Z'))).toBe(
      '2026-12-27',
    );
    expect(lastCompletedDay(new Date('2026-12-28T12:30:00Z'))).toBe(
      '2026-12-28',
    );
    expect(lastCompletedDay(new Date('2026-12-28T19:00:00Z'))).toBe(
      '2026-12-28',
    );
  });
  it('steps over month ends', () =>
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01'));
});
