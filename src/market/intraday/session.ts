/** [start in seconds since 1970, open, high, low, close, volume] of 5 minutes, as the broker sent it. */
export type IntradayRow = [number, number, number, number, number, number];

/** The size that is stored. Larger candles are made from it. */
export const BASE_SECONDS = 300;
const IST_SECONDS = 19_800;
const DAY_SECONDS = 86_400;
const clock = (time: string): number => {
  const [h, m] = time.split(':').map(Number);
  return h * 3600 + m * 60;
};
export const OPENS = clock('09:15');

export const toTime = (day: string, time: string): number =>
  Date.parse(`${day}T00:00:00Z`) / 1000 + clock(time) - IST_SECONDS;

export const dayOf = (t: number): string =>
  new Date((t + IST_SECONDS) * 1000).toISOString().slice(0, 10);

/** Seconds since midnight in India. */
export const secondOfDay = (t: number): number =>
  (t + IST_SECONDS) % DAY_SECONDS;

/** In these months the closing auction began at 15:15, and its candle is not regular trading. */
const closesAt = (day: string): number =>
  clock(day >= '2026-08-03' && day <= '2026-12-06' ? '15:15' : '15:30');

/** Regular trading only: no auction, no filler without trades, and no candle that is still running. */
export const regularCandles = (
  rows: IntradayRow[],
  now: number,
): IntradayRow[] =>
  rows.filter(([t, , , , , volume]) => {
    const second = secondOfDay(t);
    return (
      second >= OPENS &&
      second + BASE_SECONDS <= closesAt(dayOf(t)) &&
      volume > 0 &&
      t + BASE_SECONDS <= now
    );
  });
