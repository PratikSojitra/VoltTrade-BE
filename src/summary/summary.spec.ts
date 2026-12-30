import type { PatternView } from '../training/patterns.service';
import type { BotAccount } from '../bot/bot.store';
import type { JournalTrade } from '../journal/journal.service';
import { daySummary, isBehind } from './summary';

const DAY = '2026-12-24';
const at = (day: string, time: string) => new Date(`${day}T${time}+05:30`);

const bot = (changes: Partial<BotAccount>) =>
  ({
    id: 1,
    name: 'Bot',
    isActive: true,
    note: null,
    tradedThrough: DAY,
    trades: [],
    ...changes,
  }) as unknown as BotAccount;

describe('the summary of a day', () => {
  it('lists what the bots did on that day, and only then', () => {
    const trade = { symbol: 'TCS', pattern: 'BULL_FLAG', entryDay: DAY };
    const old = { ...trade, symbol: 'INFY', entryDay: '2026-12-01' };
    const { opened, closed } = daySummary(
      DAY,
      [
        bot({
          trades: [
            trade,
            { ...old, exitDay: DAY, reason: 'TARGET', pnl: 500, r: 2 },
            { ...old, exitDay: '2026-12-23', reason: 'STOP', pnl: -9, r: -1 },
          ] as never,
        }),
      ],
      [],
      [],
    );
    expect(opened).toEqual([{ who: 'Bot', symbol: 'TCS' }]);
    expect(closed).toEqual([
      { who: 'Bot', symbol: 'INFY', reason: 'TARGET', pnl: 500, r: 2 },
    ]);
  });

  it('puts the own trades first, with their result', () => {
    const own = [
      { symbol: 'M&M', entryDay: DAY, exitDay: null },
      {
        symbol: 'ITC',
        entryDay: '2026-12-01',
        exitDay: DAY,
        reason: 'STOP',
        pnl: -100,
        r: -1.05,
      },
    ] as unknown as JournalTrade[];
    const { opened, closed } = daySummary(
      DAY,
      [bot({ trades: [{ symbol: 'TCS', entryDay: DAY }] as never })],
      own as never,
      [],
    );
    expect(opened.map((t) => t.who)).toEqual(['You', 'Bot']);
    expect(closed).toEqual([
      { who: 'You', symbol: 'ITC', reason: 'STOP', pnl: -100, r: -1.05 },
    ]);
  });

  it('names new patterns, the best match first', () => {
    const pattern = (symbol: string, day: string, matchScore: number) =>
      ({ id: symbol, symbol, day, matchScore, pattern: 'X' }) as never;
    const { patterns } = daySummary(DAY, [], [], [
      pattern('A', DAY, 60),
      pattern('B', DAY, 90),
      pattern('C', '2026-12-23', 99),
    ] as PatternView[]);
    expect(patterns.map((p) => p.symbol)).toEqual(['B', 'A']);
  });

  it('names bots that stopped or wait, but not those paused by the owner', () => {
    const { stopped } = daySummary(
      DAY,
      [
        bot({ name: 'Fine' }),
        bot({ name: 'Paused by hand', isActive: false }),
        bot({ id: 3, name: 'Limit', isActive: false, note: 'Reached' }),
        bot({ id: 4, name: 'Busy', note: 'Rate limit' }),
      ],
      [],
      [],
    );
    expect(stopped).toEqual([
      { id: 3, name: 'Limit', note: 'Reached' },
      { id: 4, name: 'Busy', note: 'Rate limit' },
    ]);
  });
});

describe('missing prices', () => {
  // 24 December 2026 is a Thursday.
  it.each([
    ['the same evening', at(DAY, '20:00'), false],
    ['Friday before the prices are final', at('2026-12-25', '17:00'), false],
    ['Friday evening', at('2026-12-25', '18:30'), true],
  ])('are noticed on %s: %s', (_, now, expected) => {
    expect(isBehind(DAY, now)).toBe(expected);
  });
  it('are not expected for a weekend', () => {
    expect(isBehind('2026-12-25', at('2026-12-27', '20:00'))).toBe(false);
    expect(isBehind('2026-12-25', at('2026-12-28', '12:00'))).toBe(false);
    expect(isBehind('2026-12-25', at('2026-12-28', '18:30'))).toBe(true);
  });
});
