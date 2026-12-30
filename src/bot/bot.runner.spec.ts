import { BadRequestException } from '@nestjs/common';
import { appendFileSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { LlmClient, LlmResult } from '../ai/llm.client';
import { hasFixture } from '../engine/testing/fixture';
import { dataPath } from '../storage/json-file';
import { TrainingStore } from '../training/training.store';
import { testBot, worstFall } from './testing';

const take: LlmResult = {
  ok: true,
  decision: { action: 'TAKE', confidence: 70, reason: 'Test' },
  tokensIn: 10,
  tokensOut: 5,
};
const fakeAi = (decide: () => LlmResult) => {
  const client = {
    calls: 0,
    listModels: () => Promise.resolve([]),
    decide: () => {
      client.calls++;
      return Promise.resolve(decide());
    },
  };
  return client as unknown as LlmClient & { calls: number };
};
const ai = {
  brain: 'AI',
  providerId: 1,
  model: 'm',
  startDay: '2026-06-30',
} as const;

it('the bot has no way to reach the broker', () => {
  for (const file of readdirSync(__dirname).filter(
    (f) => !f.endsWith('.spec.ts'),
  ))
    expect(readFileSync(join(__dirname, file), 'utf8')).not.toMatch(/broker/);
});

jest.setTimeout(60_000);
const withRealPrices = hasFixture ? it : it.skip;

describe('BotRunner', () => {
  afterEach(() => jest.restoreAllMocks());

  withRealPrices(
    'repeats the prototype: 2020 onward, taking every pattern',
    async () => {
      const bot = await testBot();
      const a = bot.account();
      await bot.runner.runAll();
      // The prototype leaves out trades that were unfinished at the end of the data.
      expect(a.trades.filter((t) => t.entryDay <= '2026-11-26')).toHaveLength(
        501,
      );
      expect(a.values.find(([d]) => d === '2026-11-26')![1]).toBeCloseTo(
        990_894,
        -1,
      );
      expect(worstFall(a.values, a.startCash)).toBeCloseTo(0.288, 3);
      // Cash plus open trades is always the account value.
      const open = a.trades.filter((t) => !t.exitDay);
      const worth = open.reduce(
        (sum, t) =>
          sum + t.qty * bot.runner.lastPrice(t.symbol, a.tradedThrough)!,
        a.cash,
      );
      expect(a.values.at(-1)![1]).toBeCloseTo(worth, 4);
      expect(open.length).toBeLessThanOrEqual(a.maxOpen);
    },
  );

  it('gives the same trades after days offline as when run every day', async () => {
    const bot = await testBot();
    const all = bot.candles.tradingDaysAfter('2026-08-31');
    const late = bot.account({ startDay: '2026-08-31' });
    const daily = bot.account({ startDay: '2026-08-31' });
    await bot.runner.runAll();
    const expected = JSON.stringify(late.trades);
    Object.assign(daily, {
      trades: [],
      values: [],
      pending: [],
      outcomes: {},
      cash: daily.startCash,
      tradedThrough: '2026-08-31',
      decidedThrough: '2026-08-31',
    });
    late.isActive = false;
    for (const day of all) {
      jest
        .spyOn(bot.candles, 'tradingDaysAfter')
        .mockImplementation((from) => all.filter((d) => d > from && d <= day));
      await bot.runner.runAll();
    }
    expect(JSON.stringify(daily.trades)).toBe(expected);
    expect(late.trades.length).toBeGreaterThan(5);
  });

  it('learns weekly and never from results that were not known yet', async () => {
    const bot = await testBot();
    const a = bot.account({ brain: 'TRAINED', startDay: '2026-06-30' });
    await bot.runner.runAll();
    const models = [...bot.training.models.values()];
    expect(models.length).toBeGreaterThan(15);
    for (const m of models)
      expect(bot.training.finishedBy(m.trainedThrough, 'LOOSE')).toHaveLength(
        m.trainedOn,
      );
    expect(a.modelState!.inUse).toBeTruthy();
    const decisions = bot.training.allDecisions();
    expect(new Set(decisions.map((d) => d.action))).toEqual(
      new Set(['TAKE', 'SKIP']),
    );
  });

  it('asks the AI once per pattern and keeps everything in the training file', async () => {
    const client = fakeAi(() => take);
    const bot = await testBot(client);
    const a = bot.account({ ...ai, providerName: 'Gemini' });
    await bot.runner.runAll();
    const patterns = bot.cases.countAfter('2026-06-30', 'STRICT');
    expect(client.calls).toBe(patterns);
    expect(a.callsUsed).toBe(patterns);
    expect(a.trades.length).toBeGreaterThan(5);
    await bot.runner.runAll();
    expect(client.calls).toBe(patterns);
    // A fresh start reads the same data back from the one file.
    const reread = new TrainingStore();
    reread.onModuleInit();
    expect(reread.cases).toEqual(bot.training.cases);
    expect(reread.allDecisions()).toEqual(bot.training.allDecisions());
    expect(reread.allDecisions()[0]).toMatchObject({
      provider: 'Gemini',
      model: 'm',
      action: 'TAKE',
    });
  });

  it('waits when the AI is busy, then carries on from the same pattern', async () => {
    let answer: LlmResult = take;
    let left = 3;
    const client = fakeAi(() => (left-- > 0 ? take : answer));
    answer = { ok: false, kind: 'UNAVAILABLE', message: 'Rate limit' };
    const bot = await testBot(client);
    const a = bot.account(ai);
    await bot.runner.runAll();
    expect(a).toMatchObject({ isActive: true, note: 'Rate limit' });
    expect(bot.training.allDecisions()).toHaveLength(3);
    answer = take;
    await bot.runner.runAll();
    expect(a.note).toBeNull();
    expect(bot.training.allDecisions()).toHaveLength(
      bot.cases.countAfter('2026-06-30', 'STRICT'),
    );
    expect(new Set(a.values.map(([d]) => d)).size).toBe(a.values.length); // no day played twice
  });

  it('pauses on a rejected key, and never trades on an error', async () => {
    const rejected = await testBot(
      fakeAi(() => ({ ok: false, kind: 'CONFIG', message: 'Bad key' })),
    );
    const a = rejected.account(ai);
    await rejected.runner.runAll();
    expect(a).toMatchObject({ isActive: false, note: 'Bad key', trades: [] });

    const refusing = await testBot(
      fakeAi(() => ({ ok: false, kind: 'REFUSED', message: 'No' })),
    );
    const b = refusing.account(ai);
    await refusing.runner.runAll();
    expect(b.trades).toEqual([]);
    expect(
      refusing.training.allDecisions().every((d) => d.action === 'ERROR'),
    ).toBe(true);
  });

  it('asks a busy AI again by itself, and does not count refused calls', async () => {
    let isBusy = true;
    const bot = await testBot(
      fakeAi(() =>
        isBusy
          ? {
              ok: false,
              kind: 'UNAVAILABLE',
              message: 'Rate limit',
              isRateLimit: true,
            }
          : take,
      ),
    );
    const a = bot.account(ai);
    const timer = jest.spyOn(global, 'setTimeout');
    await bot.runner.runAll();
    expect(a).toMatchObject({ note: 'Rate limit', callsUsed: 0 });
    const [retry, wait] = timer.mock.calls.at(-1)!;
    expect(wait).toBe(60_000);
    isBusy = false;
    retry();
    await bot.runner.runAll();
    expect(a.note).toBeNull();
    expect(a.decidedThrough).toBe(bot.candles.completeThrough);
    timer.mockRestore();
  });

  it('waits for the pattern scan before it moves on', async () => {
    const bot = await testBot();
    const a = bot.account({ startDay: '2026-06-30' });
    bot.cases.indexByDay(''); // as at the start of the app
    await bot.runner.runAll();
    expect(a.decidedThrough).toBe('2026-06-30');
    bot.cases.indexByDay();
    await bot.runner.runAll();
    expect(a.trades.length).toBeGreaterThan(5);
  });

  it('closes a trade when its stock leaves the index', async () => {
    const bot = await testBot();
    const a = bot.account({ startDay: '2026-06-30' });
    await bot.runner.runAll();
    const trade = a.trades.find((t) => !t.exitDay)!;
    const last = bot.candles.completeThrough!;
    const price = bot.runner.lastPrice(trade.symbol, last)!;
    bot.candles.stocks = bot.candles.stocks.filter(
      (s) => s.symbol !== trade.symbol,
    );
    for (const { symbol } of bot.candles.stocks) {
      const row = bot.candles.lastRow(symbol)!;
      bot.candles.add(symbol, [['2026-12-28', ...row.slice(1)] as typeof row]);
    }
    bot.candles.save();
    await bot.cases.refresh();
    await bot.runner.runAll();
    expect(trade).toMatchObject({ exitDay: '2026-12-28', reason: 'TIMEOUT' });
    expect(trade.exit).toBeCloseTo(price, 6);
  });

  it('keeps the app running when a save is refused', async () => {
    const bot = await testBot();
    bot.account({ startDay: '2026-11-30' });
    jest.spyOn(bot.bots, 'save').mockImplementation(() => {
      throw new Error('EPERM');
    });
    await expect(bot.runner.runAll()).resolves.toBeUndefined();
  });

  it('pauses with a clear message when the saved key cannot be read', async () => {
    const bot = await testBot();
    const a = bot.account(ai);
    jest.spyOn(bot.providers, 'client').mockImplementation(() => {
      throw new BadRequestException('Enter the key again');
    });
    await bot.runner.runAll();
    expect(a).toMatchObject({
      isActive: false,
      note: 'Enter the key again',
      callsUsed: 0,
    });
  });

  it('stops at the call limit', async () => {
    const client = fakeAi(() => take);
    const bot = await testBot(client);
    const a = bot.account({ ...ai, maxCalls: 4 });
    await bot.runner.runAll();
    expect(client.calls).toBe(4);
    expect(a.isActive).toBe(false);
    expect(a.note).toContain('limit of 4');
  });

  it('says which limit stopped it, and forgets that when it can go on', async () => {
    const limit = {
      ok: false,
      kind: 'UNAVAILABLE',
      message: 'Limit',
      isRateLimit: true,
    } as const;
    let answer: LlmResult = limit;
    const client = fakeAi(() => answer);
    const bot = await testBot(client);
    const a = bot.account({ ...ai, maxCalls: 2 });
    const first = bot.cases
      .daysAfter(ai.startDay)
      .flatMap((day) => bot.cases.on(day, 'STRICT'));
    const stoppedAt = (n: number, status: string) =>
      expect(a.blocked).toEqual({ caseId: first[n].id, status });

    await bot.runner.runAll();
    stoppedAt(0, 'RATE_LIMITED');
    answer = { ...limit, isDailyLimit: true };
    await bot.runner.runAll();
    stoppedAt(0, 'DAILY_CAP_REACHED');
    answer = { ok: false, kind: 'UNAVAILABLE', message: 'Offline' };
    await bot.runner.runAll();
    stoppedAt(0, 'ERROR');
    expect(a.callsUsed).toBe(1);
    answer = take;
    await bot.runner.runAll();
    stoppedAt(1, 'CALL_LIMIT_REACHED');
    // A limit is no decision. Saved as one, the pattern would never be asked about again.
    expect(bot.training.allDecisions()).toHaveLength(1);

    Object.assign(a, { maxCalls: 300, isActive: true });
    await bot.runner.runAll();
    expect(a.blocked).toBeNull();
    expect(bot.training.allDecisions()).toHaveLength(first.length);
    expect(bot.training.allDecisions().every((d) => d.action === 'TAKE')).toBe(
      true,
    );
  });

  it('stays paused without a message when it was paused during a refused call', async () => {
    const bot = await testBot(
      fakeAi(() => {
        a.isActive = false;
        return {
          ok: false,
          kind: 'UNAVAILABLE',
          message: 'Limit',
          isRateLimit: true,
        };
      }),
    );
    const a = bot.account(ai);
    await bot.runner.runAll();
    expect(a).toMatchObject({ note: null, blocked: null, callsUsed: 0 });
  });

  it('does not let a slow AI hold up the bots without one', async () => {
    let answer = (): void => undefined;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const client = fakeAi(() => take);
    const decide = client.decide.bind(client);
    client.decide = (...args) => slow.then(() => decide(...args));
    const bot = await testBot(client);
    const a = bot.account(ai);
    const run = bot.runner.runAll();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bot.runner.isBusyWith(a.id)).toBe(true);
    // Added while the AI is thinking.
    const rules = bot.account({ startDay: ai.startDay });
    void bot.runner.runAll();
    const end = Date.now() + 10_000;
    while (rules.decidedThrough !== bot.candles.completeThrough) {
      if (Date.now() > end) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const wasWaiting = a.decidedThrough !== bot.candles.completeThrough;
    answer();
    await run;
    expect(rules.decidedThrough).toBe(bot.candles.completeThrough);
    expect(wasWaiting).toBe(true);
    expect(a.decidedThrough).toBe(bot.candles.completeThrough);
    expect(bot.runner.isBusyWith(a.id)).toBe(false);
  });

  describe('AI_CALL_DELAY_MS', () => {
    const waits = (bot: Awaited<ReturnType<typeof testBot>>) => {
      const list: number[] = [];
      bot.brains.wait = (ms) => {
        list.push(ms);
        return Promise.resolve();
      };
      return list;
    };

    it.each(['', '0', '-5', '6s'])('does not wait with "%s"', async (value) => {
      const bot = await testBot(fakeAi(() => take));
      process.env.AI_CALL_DELAY_MS = value;
      const list = waits(bot);
      bot.account(ai);
      await bot.runner.runAll();
      expect(list).toEqual([]);
    });

    it('waits before every call but the first, also between two bots of one provider', async () => {
      const client = fakeAi(() => take);
      const bot = await testBot(client);
      process.env.AI_CALL_DELAY_MS = '60000';
      const list = waits(bot);
      bot.account({ ...ai, startDay: '2026-11-30' });
      bot.account({ ...ai, startDay: '2026-11-30' });
      await bot.runner.runAll();
      expect(client.calls).toBeGreaterThan(2);
      expect(list).toHaveLength(client.calls - 1);
      for (const ms of list) {
        expect(ms).toBeGreaterThan(50_000);
        expect(ms).toBeLessThanOrEqual(60_000);
      }
    });

    it('follows the calls a minute set for a provider before the .env file', async () => {
      const client = fakeAi(() => take);
      const bot = await testBot(client);
      process.env.AI_CALL_DELAY_MS = '1000';
      jest
        .spyOn(bot.providers, 'get')
        .mockReturnValue({ callsPerMinute: 5 } as never);
      const list = waits(bot);
      bot.account({ ...ai, startDay: '2026-11-30' });
      await bot.runner.runAll();
      expect(list).toHaveLength(client.calls - 1);
      for (const ms of list) {
        // 12 seconds, and a tenth more to be safe.
        expect(ms).toBeGreaterThan(12_000);
        expect(ms).toBeLessThanOrEqual(13_200);
      }
    });

    it('does not make one provider wait for another', async () => {
      const client = fakeAi(() => take);
      const bot = await testBot(client);
      process.env.AI_CALL_DELAY_MS = '60000';
      const list = waits(bot);
      bot.account({ ...ai, startDay: '2026-11-30' });
      bot.account({ ...ai, startDay: '2026-11-30', providerId: 2 });
      await bot.runner.runAll();
      expect(list).toHaveLength(client.calls - 2);
    });

    it('does not call the AI for a bot that was paused or deleted meanwhile', async () => {
      const client = fakeAi(() => take);
      const bot = await testBot(client);
      process.env.AI_CALL_DELAY_MS = '60000';
      const a = bot.account(ai);
      bot.brains.wait = () => {
        a.isActive = false;
        return Promise.resolve();
      };
      await bot.runner.runAll();
      expect(client.calls).toBe(1);
      a.isActive = true;
      bot.brains.wait = () => {
        bot.bots.remove(a.id);
        return Promise.resolve();
      };
      await bot.runner.runAll();
      expect(client.calls).toBe(1);
    });
  });

  it('survives a training file cut short by a crash', async () => {
    const bot = await testBot();
    const file = dataPath('training.jsonl');
    appendFileSync(file, '{"type":"decision","caseId":"STR');
    const reread = new TrainingStore();
    reread.onModuleInit();
    expect(reread.cases.size).toBe(bot.training.cases.size);
  });
});
