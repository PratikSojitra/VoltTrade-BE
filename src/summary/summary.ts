import type { BotAccount } from '../bot/bot.store';
import type { JournalService } from '../journal/journal.service';
import { addDays, lastCompletedDay } from '../market/ist';
import type { PatternView } from '../training/patterns.service';

type OwnTrade = ReturnType<JournalService['view']>;

/** What happened on `day`, the last one with prices for all stocks. */
export function daySummary(
  day: string,
  bots: BotAccount[],
  own: OwnTrade[],
  patterns: PatternView[],
) {
  // The owner can trade today, before today's prices are in.
  const lists = [
    { who: 'You', trades: own, isOn: (d: string) => d >= day },
    ...bots.map((b) => ({
      who: b.name,
      trades: b.trades,
      isOn: (d: string) => d === day,
    })),
  ];
  return {
    day,
    patterns: patterns
      .filter((p) => p.day === day)
      .sort((a, b) => b.matchScore - a.matchScore)
      .map(({ id, symbol, pattern, matchScore }) => ({
        id,
        symbol,
        pattern,
        matchScore,
      })),
    opened: lists.flatMap(({ who, trades, isOn }) =>
      trades
        .filter((t) => isOn(t.entryDay))
        .map(({ symbol }) => ({ who, symbol })),
    ),
    closed: lists.flatMap(({ who, trades, isOn }) =>
      trades
        .filter((t) => t.exitDay && isOn(t.exitDay))
        .map(({ symbol, reason, pnl, r }) => ({
          who,
          symbol,
          reason: reason!,
          pnl: pnl!,
          r: r!,
        })),
    ),
    /** A note says why. The owner's own pause has none. */
    stopped: bots
      .filter((b) => b.note)
      .map(({ id, name, note }) => ({ id, name, note: note! })),
  };
}

/** True if a trading day may have ended since `day`. Holidays are not known, so on one of them this is wrong. */
export function isBehind(day: string, now = new Date()): boolean {
  for (let d = addDays(day, 1); d <= lastCompletedDay(now); d = addDays(d, 1))
    if (![0, 6].includes(new Date(d).getUTCDay())) return true;
  return false;
}
