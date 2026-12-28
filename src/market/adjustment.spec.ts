import {
  adjustedBars,
  factorAfter,
  Row,
  unadjust,
  uncoveredGap,
} from './adjustment';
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
