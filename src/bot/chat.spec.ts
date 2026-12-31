import { ConflictException } from '@nestjs/common';
import { readFileSync } from 'fs';
import type { LlmClient, LlmResult } from '../ai/llm.client';
import { dataPath } from '../storage/json-file';
import type { BotAccount } from './bot.store';
import { checkAccount } from './check';
import { testBot } from './testing';

jest.setTimeout(60_000);

type Bot = Awaited<ReturnType<typeof testBot>>;
const REASON = 'RELIANCE won an order on 24 December';
const ist = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);

/** As if the prices ended on this day. */
function endPricesOn(bot: Bot, day: string) {
  const { file } = bot.candles as unknown as {
    file: { completeThrough: string };
  };
  file.completeThrough = day;
  bot.cases.indexByDay();
}
/** Days with two patterns or more, and the trading day before each. */
function busyDays(bot: Bot) {
  const days = bot.candles.tradingDaysAfter('2026-06-30');
  return days
    .map((day, i) => ({ day, before: days[i - 1] }))
    .filter((x) => x.before && bot.cases.on(x.day, 'STRICT').length > 1);
}
const allOn = (bot: Bot, from: string) =>
  bot.cases.daysAfter(from).flatMap((d) => bot.cases.on(d, 'STRICT'));
const pending = (bot: Bot, account: BotAccount) =>
  bot.chat.pendingBlind().find((p) => p.accountId === account.id)!;

/** An open bot in the evening of a day with new patterns. */
async function openBot(client?: LlmClient) {
  const bot = await testBot(client);
  const { day, before } = busyDays(bot).at(-1)!;
  endPricesOn(bot, day);
  bot.chat.now = () => ist(day, '20:00');
  const account = bot.account({ brain: 'EXTERNAL', startDay: before });
  await bot.runner.runAll();
  return { bot, account, day, items: bot.cases.on(day, 'STRICT') };
}

describe('an open chat bot', () => {
  it('waits for an answer, and holds up no other bot', async () => {
    const { bot, account, items, day } = await openBot();
    const rules = bot.account({ startDay: account.startDay });
    await bot.runner.runAll();
    expect(rules.decidedThrough).toBe(day);
    expect(account.decidedThrough).toBe(account.startDay);
    expect(account).toMatchObject({
      isActive: true,
      blocked: { caseId: items[0].id, status: 'WAITING_FOR_ANSWER' },
    });
    expect(account.note).toMatch(
      new RegExp(`^${items.length} patterns to answer .*09:15`),
    );
    expect(bot.training.allDecisions().map((d) => d.accountId)).not.toContain(
      account.id,
    );
  });

  it('shows what was known that day, and nothing about the result', async () => {
    const { bot, account, items, day } = await openBot();
    const [{ patterns, ...about }] = bot.chat.pendingOpen();
    expect(about).toEqual({
      accountId: account.id,
      name: account.name,
      deadline: expect.stringMatching(/^2026-\d\d-\d\d 09:15 IST$/),
    });
    expect(patterns.map((p) => p.id)).toEqual(items.map((c) => c.id));
    expect(Object.keys(patterns[0]).sort()).toEqual([
      'day',
      'facts',
      'id',
      'level',
      'matchScore',
      'pattern',
      'points',
      'stop',
      'symbol',
      'target',
    ]);
    const close = bot.candles.closeAtOrBefore(items[0].symbol, day)!;
    expect(patterns[0].level).toBeCloseTo((items[0].level * close) / 100, 6);
    expect(patterns[0].points.length).toBeGreaterThan(1);
  });

  it('takes answers in any order, then trades like its rules-only twin', async () => {
    const { bot, account, items, day } = await openBot();
    const rules = bot.account({ startDay: account.startDay });
    const answer = (id: string) => bot.chat.answer(account, id, 'TAKE', REASON);
    [...items].reverse().forEach((c, i) =>
      expect(answer(c.id)).toEqual({
        saved: true,
        left: items.length - 1 - i,
      }),
    );
    expect(() => answer(items[0].id)).toThrow(ConflictException);
    await bot.runner.runAll();
    expect(account).toMatchObject({
      decidedThrough: day,
      note: null,
      blocked: null,
    });
    // The next day comes, and the trades open.
    endPricesOn(bot, bot.candles.lastDay('TCS')!);
    endPricesOn(bot, bot.candles.tradingDaysAfter(day)[0]);
    bot.chat.now = () => ist('2027-01-04', '20:00');
    await bot.runner.runAll();
    expect(account.trades).toEqual(rules.trades);
    expect(account.trades.length).toBeGreaterThan(0);
    expect(account.values).toEqual(rules.values);
    expect(checkAccount(account, bot.candles).problems).toEqual([]);
  });

  it('refuses an answer after the deadline, and goes on with the pattern missed', async () => {
    const { bot, account, items, day } = await openBot();
    bot.chat.now = () => ist('2027-01-04', '09:15');
    expect(bot.chat.pendingOpen()[0].patterns).toEqual([]);
    expect(() => bot.chat.answer(account, items[0].id, 'TAKE', REASON)).toThrow(
      ConflictException,
    );
    await bot.runner.runAll();
    expect(account).toMatchObject({ decidedThrough: day, note: null });
    expect(account.pending).toEqual([]);
    for (const c of items)
      expect(bot.training.decision(account.id, c.id)).toMatchObject({
        action: 'ERROR',
        reason: 'No answer before the market opened',
      });
  });

  it('voids an answer given after a weekend session had opened', async () => {
    const { bot, account, items, day } = await openBot();
    const [next] = (() => {
      endPricesOn(bot, bot.candles.lastDay('TCS')!);
      return bot.candles.tradingDaysAfter(day);
    })();
    endPricesOn(bot, day);
    const [early, late] = items;
    bot.chat.now = () => ist(next, '09:14');
    bot.chat.answer(account, early.id, 'TAKE', 'In time');
    // Such as a Sunday, when the deadline is still a day away.
    jest.spyOn(bot.chat, 'isMissed').mockImplementation((_, d) => d !== day);
    bot.chat.now = () => ist(next, '09:15');
    for (const c of items.slice(1))
      bot.chat.answer(account, c.id, 'TAKE', 'Too late');
    await bot.runner.runAll();
    endPricesOn(bot, next);
    await bot.runner.runAll();
    const decision = (id: string) => bot.training.decision(account.id, id);
    expect(decision(early.id)!.action).toBe('TAKE');
    expect(decision(late.id)).toMatchObject({
      action: 'ERROR',
      reason: 'Answered after the market opened',
    });
    const ids = [
      ...account.trades.map((t) => t.caseId),
      ...Object.keys(account.outcomes),
      ...account.pending.map((p) => p.caseId),
    ];
    expect(ids).toEqual([early.id]);
    jest.restoreAllMocks();
  });

  it('misses everything of a week without the app, and asks only about the newest day', async () => {
    const bot = await testBot();
    const days = busyDays(bot);
    const { day } = days.at(-1)!;
    endPricesOn(bot, day);
    bot.chat.now = () => ist(day, '20:00');
    const account = bot.account({
      brain: 'EXTERNAL',
      startDay: days.at(-4)!.before,
    });
    await bot.runner.runAll();
    const newest = bot.cases.on(day, 'STRICT').length;
    const missed = allOn(bot, account.startDay).length - newest;
    expect(missed).toBeGreaterThan(0);
    expect(bot.training.allDecisions()).toHaveLength(missed);
    expect(account.trades).toEqual([]);
    expect(bot.chat.pendingOpen()[0].patterns).toHaveLength(newest);
  });

  it('gives a paused bot no questions, and takes no answers for it', async () => {
    const { bot, account, items } = await openBot();
    account.isActive = false;
    expect(bot.chat.pendingOpen()).toEqual([]);
    expect(() => bot.chat.answer(account, items[0].id, 'TAKE', REASON)).toThrow(
      'paused',
    );
  });

  it('keeps the words of the chat out of the training file', async () => {
    const { bot, account, items } = await openBot();
    bot.chat.answer(account, items[0].id, 'SKIP', REASON, 'Claude Desktop');
    expect(account.reasons).toEqual({ [items[0].id]: REASON });
    expect(readFileSync(dataPath('training.jsonl'), 'utf8')).not.toContain(
      REASON,
    );
    expect(bot.training.decision(account.id, items[0].id)).toMatchObject({
      brain: 'EXTERNAL',
      provider: 'Claude Desktop',
      action: 'SKIP',
      reason: 'Decided by a chat',
    });
  });
});

describe('a blind chat bot', () => {
  const START = '2026-09-30';
  const blind = async (client?: LlmClient) => {
    const bot = await testBot(client);
    const account = bot.account({
      brain: 'EXTERNAL',
      isBlind: true,
      startDay: START,
    });
    await bot.runner.runAll();
    return { bot, account, items: allOn(bot, START) };
  };

  it('gets one pattern at a time, oldest first, with what an AI bot gets', async () => {
    const inputs: object[] = [];
    const client = {
      decide: (_model: string, _prompt: string, input: object) => {
        inputs.push(input);
        return Promise.resolve<LlmResult>({
          ok: true,
          decision: { action: 'SKIP', confidence: 60, reason: 'Test' },
          tokensIn: 1,
          tokensOut: 1,
        });
      },
    } as unknown as LlmClient;
    const { bot, account, items } = await blind(client);
    bot.account({ brain: 'AI', providerId: 1, model: 'm', startDay: START });
    await bot.runner.runAll();
    expect(inputs).toHaveLength(items.length);
    expect(items.length).toBeGreaterThan(5);
    for (const [i, item] of items.entries()) {
      const { left, pattern } = pending(bot, account);
      expect(left).toBe(items.length - i);
      expect(pattern!.facts).toEqual(inputs[i]);
      // Asked again, it is the same question.
      expect(pending(bot, account).pattern!.id).toBe(pattern!.id);
      const action = i % 2 ? 'SKIP' : 'TAKE';
      expect(bot.chat.answer(account, pattern!.id, action, 'Test')).toEqual({
        saved: true,
        left: items.length - i - 1,
      });
      expect(bot.training.decision(account.id, item.id)!.action).toBe(action);
      // The next question is there before the bot has moved on. Now and then it does.
      if (i % 3 === 0) await bot.runner.runFree();
    }
    expect(pending(bot, account)).toEqual({
      accountId: account.id,
      left: 0,
      pattern: null,
    });
    await bot.runner.runAll();
    expect(account.decidedThrough).toBe(bot.candles.completeThrough);
    expect(account.trades.length).toBeGreaterThan(0);
    expect(checkAccount(account, bot.candles).problems).toEqual([]);
  });

  it('is told nothing that names the stock or the day', async () => {
    const { bot, account, items } = await blind();
    const texts: string[] = [];
    for (let i = 0; i < 10; i++) {
      const question = pending(bot, account);
      texts.push(JSON.stringify(question));
      const { id } = question.pattern!;
      texts.push(JSON.stringify(bot.chat.answer(account, id, 'SKIP', 'Test')));
      try {
        bot.chat.answer(account, id, 'TAKE', 'Again');
      } catch (error) {
        texts.push((error as Error).message);
      }
    }
    expect(texts).toHaveLength(30);
    const all = texts.join('\n');
    for (const { symbol, name } of bot.candles.stocks) {
      expect(all).not.toMatch(
        new RegExp(`(?<![A-Za-z])${symbol.replace(/\W/g, '\\$&')}(?![A-Za-z])`),
      );
      expect(all).not.toContain(name);
    }
    expect(all).not.toMatch(/20\d\d-\d\d|STRICT/);
    for (const item of items) expect(all).not.toContain(item.id);
    expect(all).not.toContain(account.name);
  });

  it('refuses the id of a pattern, which would give the stock away', async () => {
    const { bot, account, items } = await blind();
    pending(bot, account);
    expect(() => bot.chat.answer(account, items[0].id, 'TAKE', 'Test')).toThrow(
      ConflictException,
    );
    expect(bot.training.allDecisions()).toEqual([]);
  });

  it('is not listed with the open bots, and the other way round', async () => {
    const { bot } = await blind();
    expect(bot.chat.pendingOpen()).toEqual([]);
    const { bot: other } = await openBot();
    expect(other.chat.pendingBlind()).toEqual([]);
  });
});

it('a waiting chat bot does not start the retry of an AI that answers well', async () => {
  const answered: LlmResult = {
    ok: true,
    decision: { action: 'SKIP', confidence: 60, reason: 'Test' },
    tokensIn: 1,
    tokensOut: 1,
  };
  let calls = 0;
  // Slower than the chat bot, so its lane ends last, as in real use.
  const client = {
    decide: async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return answered;
    },
  } as unknown as LlmClient;
  const { bot, account } = await openBot(client);
  bot.account({
    brain: 'AI',
    providerId: 1,
    model: 'm',
    startDay: account.startDay,
  });
  const timer = jest.spyOn(global, 'setTimeout');
  await bot.runner.runAll();
  expect(calls).toBeGreaterThan(0);
  expect(account.blocked).toBeTruthy();
  expect(timer.mock.calls.filter(([, ms]) => ms! >= 60_000)).toEqual([]);
  bot.runner.onApplicationShutdown();
  timer.mockRestore();
});

it('answers and waiting chat bots do not make a busy AI be asked again', async () => {
  const busy: LlmResult = {
    ok: false,
    kind: 'UNAVAILABLE',
    message: 'Rate limit',
    isRateLimit: true,
  };
  let calls = 0;
  const client = {
    decide: () => {
      calls++;
      return Promise.resolve(busy);
    },
  } as unknown as LlmClient;
  const timer = jest.spyOn(global, 'setTimeout');
  const retries = () => timer.mock.calls.filter(([, ms]) => ms! >= 60_000);
  const { bot, account, items } = await openBot(client);
  expect(retries()).toHaveLength(0);
  bot.account({
    brain: 'AI',
    providerId: 1,
    model: 'm',
    startDay: '2026-09-30',
  });
  await bot.runner.runAll();
  expect(calls).toBe(1);
  expect(retries()).toHaveLength(1);
  bot.chat.answer(account, items[0].id, 'SKIP', 'Test');
  await bot.runner.runFree();
  expect(calls).toBe(1);
  expect(retries()).toHaveLength(1);
  bot.runner.onApplicationShutdown();
  timer.mockRestore();
});
