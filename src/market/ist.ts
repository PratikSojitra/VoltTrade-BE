const IST_OFFSET_MS = 5.5 * 3600_000;

export function istNow(now = new Date()): {
  day: string;
  minutes: number;
  weekday: number;
} {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return {
    day: ist.toISOString().slice(0, 10),
    minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
    weekday: ist.getUTCDay(),
  };
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** The latest day whose daily candle is final. The day's candle is trusted from 18:00 IST. */
export function lastCompletedDay(now = new Date()): string {
  const { day, minutes } = istNow(now);
  return minutes >= 18 * 60 ? day : addDays(day, -1);
}
