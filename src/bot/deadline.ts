import { addDays } from '../market/ist';

/** When the market opens on a trading day. */
export const opensAt = (day: string): Date => new Date(`${day}T09:15:00+05:30`);

const isWeekend = (day: string) => [0, 6].includes(new Date(day).getUTCDay());

/**
 * 09:15 on the next weekday. Holidays are not known here, so before one the deadline is a day too early, which is safe.
 * A special session on a weekend is not known either: ChatService.voidLateAnswers deals with it once its prices are there.
 */
export function deadlineOf(day: string): Date {
  let next = addDays(day, 1);
  while (isWeekend(next)) next = addDays(next, 1);
  return opensAt(next);
}

/** After the deadline, or with prices of a later day, whoever knows the stock could look up what happened. */
export const isTooLate = (
  day: string,
  pricesThrough: string,
  now: Date,
): boolean => now >= deadlineOf(day) || pricesThrough > day;
