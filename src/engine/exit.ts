import type { Bars } from './types';

export const HOLD_BARS = 20;
export const COST_PCT = 0.0025;

export type ExitReason = 'STOP' | 'TARGET' | 'TIMEOUT';

/** Rescaling a price leaves rounding noise. A high of 72 must still reach a target of 72.00000000000001. */
const NOISE = 1e-9;

/** Checks one bar. The stop comes first, so a bar that touches both is a loss. */
export function checkBar(
  open: number,
  high: number,
  low: number,
  stop: number,
  target: number,
  isEntryBar: boolean,
): { price: number; reason: 'STOP' | 'TARGET' } | null {
  if (low <= stop * (1 + NOISE))
    return { price: isEntryBar ? stop : Math.min(stop, open), reason: 'STOP' };
  if (high >= target * (1 - NOISE))
    return {
      price: isEntryBar ? target : Math.max(target, open),
      reason: 'TARGET',
    };
  return null;
}

/** Profit in units of the risk taken, after costs. */
export function rMultiple(
  entry: number,
  exit: number,
  stop: number,
  costPct = COST_PCT,
): number {
  return (exit - entry - entry * costPct) / (entry - stop);
}

/** Where a trade stands: WAITING for the next day's open, NOT_ENTERED, still ACTIVE, or closed. */
export interface TradeProgress {
  status: ExitReason | 'WAITING' | 'NOT_ENTERED' | 'ACTIVE';
  endIndex: number | null;
  price: number | null;
}

/** Follows a trade from its signal for as far as the data goes. */
export function followTrade(
  bars: Bars,
  trigger: number,
  stop: number,
  target: number,
  holdBars = HOLD_BARS,
): TradeProgress {
  const first = trigger + 1;
  const last = trigger + holdBars;
  if (first >= bars.close.length)
    return { status: 'WAITING', endIndex: null, price: null };
  const entry = bars.open[first];
  if (entry <= stop || entry >= target)
    return { status: 'NOT_ENTERED', endIndex: first, price: null };
  for (let i = first; i <= last && i < bars.close.length; i++) {
    const hit = checkBar(
      bars.open[i],
      bars.high[i],
      bars.low[i],
      stop,
      target,
      i === first,
    );
    if (hit) return { status: hit.reason, endIndex: i, price: hit.price };
  }
  return last < bars.close.length
    ? { status: 'TIMEOUT', endIndex: last, price: bars.close[last] }
    : { status: 'ACTIVE', endIndex: null, price: null };
}

export interface ExitResult {
  exitIndex: number;
  reason: ExitReason;
  r: number;
}

/** 'skipped' means the open was already past the stop or target. null means the data ends too early. */
export function simulateExit(
  bars: Bars,
  trigger: number,
  stop: number,
  target: number,
  holdBars = HOLD_BARS,
  costPct = COST_PCT,
): ExitResult | 'skipped' | null {
  // Wait for all the bars, even after an early exit. Otherwise recent quick losers are over-counted.
  if (trigger + holdBars >= bars.close.length) return null;
  const { status, endIndex, price } = followTrade(
    bars,
    trigger,
    stop,
    target,
    holdBars,
  );
  if (status === 'NOT_ENTERED') return 'skipped';
  return {
    exitIndex: endIndex!,
    reason: status as ExitReason,
    r: rMultiple(bars.open[trigger + 1], price!, stop, costPct),
  };
}
