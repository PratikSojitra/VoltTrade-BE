/** The money parts of a trade, in the prices of its entry day. */
export interface TradePrices {
  entry: number;
  stop: number;
  target: number;
  qty: number;
  /** Later splits and bonuses known when the trade was saved; normally 1. */
  factor: number;
}

/** The trade as it looks after splits and bonuses since its entry. `factorNow` is factorAfter(entry day) today. */
export function inTodaysPrices(trade: TradePrices, factorNow: number) {
  const scale = factorNow / trade.factor;
  return {
    scale,
    entry: trade.entry / scale,
    stop: trade.stop / scale,
    target: trade.target / scale,
    qty: trade.qty * scale,
  };
}
