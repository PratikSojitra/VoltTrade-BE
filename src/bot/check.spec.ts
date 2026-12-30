import { checkAccount } from './check';
import { testBot } from './testing';

jest.setTimeout(60_000);

describe('self-check of a bot', () => {
  const setup = async () => {
    const bot = await testBot();
    const a = bot.account({ startDay: '2025-12-31' });
    await bot.runner.runAll();
    const problems = () => checkAccount(a, bot.candles).problems;
    return { bot, a, problems };
  };

  it('finds nothing wrong with a bot that ran for years', async () => {
    const bot = await testBot();
    const a = bot.account();
    await bot.runner.runAll();
    expect(checkAccount(a, bot.candles)).toEqual({
      trades: a.trades.length,
      problems: [],
    });
    expect(a.trades.length).toBeGreaterThan(100);
  });

  it('has nothing to say about a new bot', async () => {
    const bot = await testBot();
    expect(checkAccount(bot.account(), bot.candles)).toEqual({
      trades: 0,
      problems: [],
    });
  });

  it('still agrees after a split', async () => {
    const { bot, a, problems } = await setup();
    const { symbol } = a.trades.find((t) => !t.exitDay)!;
    // As if a 1:2 split of this stock had just been added to the list.
    const { day, open, high, low, close } = bot.candles.bars(symbol);
    for (const list of [open, high, low, close])
      for (let i = 0; i < day.length; i++) list[i] /= 2;
    const factor = bot.candles.factorAfter.bind(bot.candles);
    bot.candles.factorAfter = (s, d) => factor(s, d) * (s === symbol ? 2 : 1);
    expect(problems()).toEqual([]);
  });

  it('notices a wrong entry, exit, cash, or value', async () => {
    const { a, problems } = await setup();
    const closed = a.trades.find((t) => t.exitDay)!;
    const spoil = (change: () => void, undo: () => void, text: RegExp) => {
      change();
      expect(problems().join()).toMatch(text);
      undo();
      expect(problems()).toEqual([]);
    };
    const { entry, exit, qty } = closed;
    spoil(
      () => (closed.entry *= 1.001),
      () => (closed.entry = entry),
      /did not open at that day's opening price/,
    );
    spoil(
      () => (closed.exit = exit! * 1.5),
      () => (closed.exit = exit),
      /closed at a price the stock did not have/,
    );
    spoil(
      () => (closed.qty += 1),
      () => (closed.qty = qty),
      /result .* does not add up/,
    );
    const { cash } = a;
    spoil(
      () => (a.cash += 10),
      () => (a.cash = cash),
      /cash does not add up/,
    );
    const last = a.values.at(-1)!;
    const value = last[1];
    spoil(
      () => (last[1] += 10),
      () => (last[1] = value),
      /value does not equal/,
    );
  });
});
