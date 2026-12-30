import { COST_PCT } from '../engine/exit';
import type { CandleStore } from '../market/candle.store';
import { inTodaysPrices } from '../market/trade-prices';
import type { BotAccount, PaperTrade } from './bot.store';

export interface AccountCheck {
  trades: number;
  problems: string[];
}

/** Rounding only. */
const isSame = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * Compares an account with the stored prices, and its money with its trades. It works everything out again from
 * the saved record, so a mistake in the runner, a damaged file, or a changed price shows up.
 */
export function checkAccount(
  account: BotAccount,
  candles: CandleStore,
): AccountCheck {
  const problems: string[] = [];
  let cash = account.startCash;
  let open = 0;
  for (const trade of account.trades) {
    problems.push(...checkTrade(trade, candles));
    if (trade.exitDay) {
      cash += trade.pnl!;
      continue;
    }
    cash -= trade.qty * trade.entry;
    const now = inTodaysPrices(
      trade,
      candles.factorAfter(trade.symbol, trade.entryDay),
    );
    open +=
      now.qty * candles.closeAtOrBefore(trade.symbol, account.tradedThrough)!;
  }
  if (!isSame(cash, account.cash))
    problems.push('The cash does not add up with the trades');
  const last = account.values.at(-1);
  if (last && !isSame(last[1], account.cash + open))
    problems.push(
      `The value does not equal cash plus open trades on ${last[0]}`,
    );
  return { trades: account.trades.length, problems };
}

function checkTrade(trade: PaperTrade, candles: CandleStore): string[] {
  const { symbol, entryDay, exitDay } = trade;
  const problems: string[] = [];
  const bars = candles.bars(symbol);
  const now = inTodaysPrices(trade, candles.factorAfter(symbol, entryDay));
  const first = candles.indexOf(symbol, entryDay);
  if (first === undefined || !isSame(now.entry, bars.open[first]))
    problems.push(
      `${symbol} on ${entryDay} did not open at that day's opening price`,
    );
  if (!exitDay) return problems;
  const exit = trade.exit! / now.scale;
  const i = candles.indexOf(symbol, exitDay);
  // No candle on that day: the stock had left the index, and closed at its last price.
  if (i !== undefined) {
    const [low, high] = [bars.low[i], bars.high[i]];
    if (!(exit >= low * (1 - 1e-6) && exit <= high * (1 + 1e-6)))
      problems.push(
        `${symbol} on ${exitDay} closed at a price the stock did not have`,
      );
  }
  const pnl =
    trade.qty * (trade.exit! - trade.entry) -
    trade.qty * trade.entry * COST_PCT;
  if (!isSame(pnl, trade.pnl!))
    problems.push(
      `The result of ${symbol}, closed on ${exitDay}, does not add up`,
    );
  return problems;
}
