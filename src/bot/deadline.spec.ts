import { deadlineOf, isTooLate } from './deadline';

const ist = (text: string) => new Date(`${text}:00+05:30`);

describe('the deadline of a chat bot', () => {
  it.each([
    ['a Wednesday', '2026-12-23', '2026-12-24T09:15'],
    // The 25th is a holiday. A day too early is safe, a day too late is not.
    ['the day before a holiday', '2026-12-24', '2026-12-25T09:15'],
    ['a Friday', '2026-12-18', '2026-12-21T09:15'],
    ['a special trading Saturday', '2026-12-19', '2026-12-21T09:15'],
  ])('is the next weekday at 09:15 for %s', (_, day, expected) => {
    expect(deadlineOf(day)).toEqual(ist(expected));
  });

  it('passes at 09:15, not before', () => {
    const at = (time: string) =>
      isTooLate('2026-12-23', '2026-12-23', ist(`2026-12-24T${time}`));
    expect(at('09:14')).toBe(false);
    expect(at('09:15')).toBe(true);
  });

  it('has passed when prices of a later day are there', () => {
    // A Friday, and a special trading session on Saturday. By the clock there is time until Monday.
    const evening = ist('2026-12-19T20:00');
    expect(isTooLate('2026-12-18', '2026-12-18', evening)).toBe(false);
    expect(isTooLate('2026-12-18', '2026-12-19', evening)).toBe(true);
  });
});
