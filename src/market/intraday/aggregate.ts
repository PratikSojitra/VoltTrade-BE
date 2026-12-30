import { IntradayRow, OPENS, secondOfDay } from './session';

/** Joins 5-minute candles, oldest first, into larger ones. They are counted from 09:15, so none reaches into another day. */
export function aggregate(rows: IntradayRow[], seconds: number): IntradayRow[] {
  const result: IntradayRow[] = [];
  for (const [t, open, high, low, close, volume] of rows) {
    const start = t - ((secondOfDay(t) - OPENS) % seconds);
    const last = result.at(-1);
    if (last?.[0] !== start) {
      result.push([start, open, high, low, close, volume]);
      continue;
    }
    last[2] = Math.max(last[2], high);
    last[3] = Math.min(last[3], low);
    last[4] = close;
    last[5] += volume;
  }
  return result;
}
