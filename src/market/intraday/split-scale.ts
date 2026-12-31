/** Large enough for a day whose high or low came in the closing auction, small enough to tell a split of 1.1 from none. */
const MAX_OFF = 0.05;

interface HighLow {
  high: number;
  low: number;
}

/**
 * What the broker's prices of a day must be multiplied with to get prices as traded: `factor` if the broker had already
 * adjusted them for later splits, 1 if not. Null if neither fits, such as after a split that is not in the list yet.
 * `daily` is the adjusted daily candle, and `factor` its later splits together.
 */
export function scaleToTraded(
  received: HighLow,
  daily: HighLow,
  factor: number,
): number | null {
  // The better one of high and low counts: the auction can set one of them.
  const off = (scale: number) =>
    Math.min(
      Math.abs((received.high * scale) / (daily.high * factor) - 1),
      Math.abs((received.low * scale) / (daily.low * factor) - 1),
    );
  const best = off(factor) < off(1) ? factor : 1;
  return off(best) <= MAX_OFF ? best : null;
}
