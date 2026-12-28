export interface Limits {
  riskPct: number;
  maxOpen: number;
}
const MAX_POSITION = 0.2;

/** Whole shares to buy: limited by risk per trade, by position size, and by cash. */
export function positionSize(
  value: number,
  cash: number,
  entry: number,
  stop: number,
  riskPct: number,
): number {
  if (entry <= stop) return 0;
  const shares = Math.min(
    (value * riskPct) / 100 / (entry - stop),
    (value * MAX_POSITION) / entry,
    cash / entry,
  );
  return Math.max(0, Math.floor(shares + 1e-9));
}
