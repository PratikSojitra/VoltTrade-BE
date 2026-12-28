import { appendFileSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { LlmClient, LlmResult } from '../ai/llm.client';
import { describeWithFixture } from '../engine/testing/fixture';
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

describeWithFixture('BotRunner on real prices', () => {
  afterEach(() => jest.restoreAllMocks());

  it('repeats the prototype: 2020 onward, taking every pattern', async () => {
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
  });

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

  it('stops at the call limit', async () => {
    const client = fakeAi(() => take);
    const bot = await testBot(client);
    const a = bot.account({ ...ai, maxCalls: 4 });
    await bot.runner.runAll();
    expect(client.calls).toBe(4);
    expect(a.isActive).toBe(false);
    expect(a.note).toContain('limit of 4');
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
