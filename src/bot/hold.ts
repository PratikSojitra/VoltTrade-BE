import { COST_PCT } from '../engine/exit';
import { CandleStore } from '../market/candle.store';

/**
 * The simplest alternative to any bot: put the same money into all index members the next morning, and keep them.
 * Only stocks that were in the index on the start day count, or later winners would flatter it.
 */
export function holdValues(
  candles: CandleStore,
  startDay: string,
  startCash: number,
  through: string,
): [string, number][] {
  const days = candles.tradingDaysAfter(startDay).filter((d) => d <= through);
  if (!days.length) return [];
  const members = candles.stocks.filter(
    ({ symbol, joined }) =>
      joined <= startDay && candles.indexOf(symbol, days[0]) !== undefined,
  );
  if (!members.length) return [];
  const shares = members.map(({ symbol }) => {
    const { open, close } = candles.bars(symbol);
    const first = candles.indexOf(symbol, days[0])!;
    // Half of the round-trip cost: these shares are never sold.
    return {
      symbol,
      qty: (startCash * (1 - COST_PCT / 2)) / members.length / open[first],
      last: close[first],
    };
  });
  return days.map((day) => {
    let value = 0;
    for (const s of shares) {
      const i = candles.indexOf(s.symbol, day);
      if (i !== undefined) s.last = candles.bars(s.symbol).close[i];
      value += s.qty * s.last;
    }
    return [day, value];
  });
}
