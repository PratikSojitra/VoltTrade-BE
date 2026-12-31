import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hasFixture, priceFile } from '../src/engine/testing/fixture';
import { mkdtempSync, readdirSync, readFileSync } from 'fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { App } from 'supertest/types';

const KEY = 'gemini-secret-key-987';
const PASSWORD = 'correct horse battery';
const dir = mkdtempSync(join(tmpdir(), 'volttrade-e2e-'));
process.env.DATA_DIR = dir;
process.env.START_CANDLES = priceFile();
// Set, not deleted: a missing setting would be read from the owner's own .env file.
process.env.ANGEL_API_KEY = '';
process.env.ANGEL_CLIENT_CODE = '';
process.env.BACKUP_DIR = join(dir, 'backups');
process.env.APP_SECRET = '0'.repeat(64);
process.env.AI_CALL_DELAY_MS = '';

jest.setTimeout(60_000);

describe('VoltTrade API', () => {
  let app: INestApplication<App>;
  let ai: Server;
  let aiUrl: string;
  let cookie = '';
  let aiCalls = 0;
  const http = () => request(app.getHttpServer());
  const get = (path: string) => http().get(`/api${path}`).set('Cookie', cookie);
  const post = (path: string, body: object = {}) =>
    http().post(`/api${path}`).set('Cookie', cookie).send(body);
  const until = async (done: () => Promise<boolean>) => {
    for (let i = 0; i < 300; i++) {
      if (await done()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Took too long');
  };

  beforeAll(async () => {
    ai = createServer((req, res) => {
      let body = '';
      req.on('data', (part: Buffer) => (body += part.toString()));
      req.on('end', () => reply(req, res, body));
    });
    const reply = (req: IncomingMessage, res: ServerResponse, body: string) => {
      const isKeyOk = req.headers.authorization === `Bearer ${KEY}`;
      res.writeHead(isKeyOk ? 200 : 400, {
        'Content-Type': 'application/json',
      });
      if (!isKeyOk)
        return res.end(
          JSON.stringify({
            error: {
              message: `API key not valid: ${req.headers.authorization}`,
            },
          }),
        );
      if (req.url === '/models')
        return res.end(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'gemini-test' }, { id: 'text-embedding-1' }],
          }),
        );
      if (body.includes('You review the record')) {
        const review = JSON.stringify({
          summary: 'Few trades.',
          findings: [],
          suggestions: ['Keep notes'],
        });
        return res.end(
          JSON.stringify({
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: { role: 'assistant', content: review },
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 5 },
          }),
        );
      }
      aiCalls++;
      const content = JSON.stringify({
        action: aiCalls % 2 ? 'TAKE' : 'SKIP',
        confidence: 60,
        reason: 'Fake answer.',
      });
      res.end(
        JSON.stringify({
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 10 },
        }),
      );
    };
    await new Promise<void>((resolve) => ai.listen(0, '127.0.0.1', resolve));
    aiUrl = `http://127.0.0.1:${(ai.address() as AddressInfo).port}`;
    // Loaded late, so the settings above are in place.
    const { AppModule } =
      jest.requireActual<typeof import('../src/app.module')>(
        '../src/app.module',
      );
    const { configureApp } =
      jest.requireActual<typeof import('../src/app.setup')>('../src/app.setup');
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    ai.close();
  });

  it('is healthy without a login, and private otherwise', async () => {
    await http()
      .get('/api/health')
      .expect(200)
      .expect({ status: 'ok', storage: 'files' });
    for (const path of [
      '/status',
      '/bot/accounts',
      '/ai/providers',
      '/training/export',
      '/auth/me',
    ])
      await http().get(`/api${path}`).expect(401);
    await http().get('/api/nope').expect(404);
  });

  it('creates the owner once, with a long password', async () => {
    await http().get('/api/auth/state').expect({ hasOwner: false });
    await http()
      .post('/api/auth/setup')
      .send({ username: 'me', password: 'short' })
      .expect(400);
    const created = await http()
      .post('/api/auth/setup')
      .send({ username: 'me', password: PASSWORD })
      .expect(200);
    cookie = created.headers['set-cookie'][0];
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    await http()
      .post('/api/auth/setup')
      .send({ username: 'other', password: PASSWORD })
      .expect(409);
    await get('/auth/me').expect(200).expect({ username: 'me' });
  });

  it('logs out for real', async () => {
    const login = await http()
      .post('/api/auth/login')
      .send({ username: 'me', password: PASSWORD })
      .expect(200);
    const second = login.headers['set-cookie'][0];
    await http().post('/api/auth/logout').set('Cookie', second).expect(204);
    await http().get('/api/auth/me').set('Cookie', second).expect(401);
    await get('/auth/me').expect(200);
  });

  it('keeps API keys secret and saves nothing with a wrong address', async () => {
    await post('/ai/providers', {
      name: 'Bad',
      kind: 'OPENAI_COMPATIBLE',
      baseUrl: 'http://example.com',
      apiKey: KEY,
    }).expect(400);
    const added = await post('/ai/providers', {
      name: 'Gemini',
      kind: 'OPENAI_COMPATIBLE',
      baseUrl: aiUrl,
      apiKey: 'wrong-key-1',
    }).expect(201);
    expect(added.body).toMatchObject({ id: 1, keyLast4: 'ey-1' });
    const refused = await get('/ai/providers/1/models').expect(400);
    expect(JSON.stringify(refused.body)).not.toContain('wrong-key-1');
    await http()
      .patch('/api/ai/providers/1')
      .set('Cookie', cookie)
      .send({ apiKey: KEY })
      .expect(200);
    await get('/ai/providers/1/models').expect(200).expect(['gemini-test']);
    const change = (body: object) =>
      http().patch('/api/ai/providers/1').set('Cookie', cookie).send(body);
    for (const wrong of [{}, { callsPerMinute: 0 }, { callsPerMinute: 1.5 }])
      await change(wrong).expect(400);
    const { body: limited } = await change({ callsPerMinute: 10 }).expect(200);
    expect(limited).toMatchObject({ callsPerMinute: 10, keyLast4: '-987' });
    const { body: free } = await change({ callsPerMinute: null }).expect(200);
    expect(free).not.toHaveProperty('callsPerMinute');
    // With another secret the saved key cannot be read, and the owner is told what to do.
    const secret = process.env.APP_SECRET;
    process.env.APP_SECRET = '1'.repeat(64);
    const unreadable = await get('/ai/providers/1/models').expect(400);
    process.env.APP_SECRET = secret;
    expect(unreadable.body.message).toContain('enter it again');
    for (const file of readdirSync(dir, { withFileTypes: true }))
      if (file.isFile())
        expect(readFileSync(join(dir, file.name), 'utf8')).not.toContain(KEY);
  });

  it('runs an AI account beside a rules-only twin', async () => {
    await until(async () => {
      const { body } = await get('/status');
      return body.training.patterns > 500 && !body.progress;
    });
    const wanted = {
      name: 'Gemini bot',
      brain: 'AI',
      providerId: 1,
      model: 'gemini-test',
      startDay: '2026-09-30',
    };
    await post('/bot/accounts', wanted).expect(400); // not tested yet
    const tested = await post('/ai/providers/1/test', {
      model: 'gemini-test',
    }).expect(200);
    expect(tested.body).toMatchObject({
      ok: true,
      decision: { action: 'TAKE' },
    });
    const estimate = await get('/bot/estimate?startDay=2026-09-30').expect(200);
    aiCalls = 0;
    await post('/bot/accounts', wanted).expect(201);
    await until(async () => {
      const { body } = await get('/bot/accounts');
      return (
        body.length === 2 &&
        body.every((a: { daysLeft: number }) => a.daysLeft === 0)
      );
    });
    expect(aiCalls).toBe(estimate.body.patterns);
    const { body: accounts } = await get('/bot/accounts');
    expect(accounts.map((a: { brain: string }) => a.brain)).toEqual([
      'RULES',
      'AI',
    ]);
    const { body: detail } = await get(
      `/bot/accounts/${accounts[1].id}`,
    ).expect(200);
    expect(detail.trades.length).toBeGreaterThan(0);
    expect(detail.decisions).toHaveLength(estimate.body.patterns);
    expect(detail.values.at(-1).day).toBe('2026-12-24');
    expect(detail.check).toEqual({
      trades: detail.trades.length,
      problems: [],
    });
    await http()
      .delete('/api/ai/providers/1')
      .set('Cookie', cookie)
      .expect(409);
    // Holding the stocks is shown beside the bot, day by day.
    expect(detail.hold.map((v: { day: string }) => v.day)).toEqual(
      detail.values.map((v: { day: string }) => v.day),
    );
    expect(detail.holdReturnPct).toBeCloseTo(
      100 * (detail.hold.at(-1).value / 1_000_000 - 1),
      6,
    );
  });

  it('warns on the dashboard when the record of a bot is wrong', async () => {
    const { BotStore } = jest.requireActual<
      typeof import('../src/bot/bot.store')
    >('../src/bot/bot.store');
    const [account] = app.get(BotStore).accounts;
    account.cash += 1000;
    const { body } = await get('/status').expect(200);
    expect(body.warnings).toEqual([
      expect.stringContaining('The cash does not add up'),
    ]);
    expect(body.warnings[0]).toContain(account.name);
    account.cash -= 1000;
    expect((await get('/status')).body.warnings).toEqual([]);
  });

  it('sums up the last day', async () => {
    const { body } = await get('/summary').expect(200);
    expect(body).toMatchObject({ day: '2026-12-24', stopped: [] });
    const { body: all } = await get('/patterns?limit=2000');
    expect(body.patterns).toHaveLength(
      all.patterns.filter((p: { day: string }) => p.day === body.day).length,
    );
  });

  it('compares AI accounts and writes a review', async () => {
    await get('/bot/compare').expect(200).expect({});
    await post('/bot/accounts', {
      name: 'Second bot',
      brain: 'AI',
      providerId: 1,
      model: 'gemini-test',
      startDay: '2026-10-30',
    }).expect(201);
    await until(async () =>
      (await get('/bot/accounts')).body.every(
        (a: { daysLeft: number }) => a.daysLeft === 0,
      ),
    );
    const { body } = await get('/bot/compare').expect(200);
    expect(body.rows).toHaveLength(2);
    expect(body.patterns).toBeGreaterThan(0);
    for (const row of body.rows)
      expect(row.take.trades + row.skip.trades).toBe(body.patterns);
    const bot = body.rows[0].id;
    const { body: review } = await post('/reviews', {
      providerId: 1,
      model: 'gemini-test',
      accountId: bot,
    }).expect(201);
    expect(review).toMatchObject({
      summary: 'Few trades.',
      provider: 'Gemini',
      accountId: bot,
    });
    expect((await get(`/reviews?accountId=${bot}`)).body).toEqual([review]);
    await post('/reviews', { providerId: 1, model: 'gemini-test' }).expect(422); // no journal trades yet
  });

  it('shows the pattern an AI bot stopped at, until its limit is raised', async () => {
    const { body: bot } = await post('/bot/accounts', {
      name: 'Limited bot',
      brain: 'AI',
      providerId: 1,
      model: 'gemini-test',
      startDay: '2026-09-30',
      maxCalls: 1,
    }).expect(201);
    const detail = async () => (await get(`/bot/accounts/${bot.id}`)).body;
    await until(async () => !(await detail()).isActive);
    const stopped = await detail();
    expect(stopped.blockedBy).toBe('CALL_LIMIT_REACHED');
    expect(stopped.decisions).toHaveLength(2);
    expect(stopped.decisions[0]).toMatchObject({
      action: 'CALL_LIMIT_REACHED',
      reason: stopped.note,
      outcome: 'Not asked yet',
      resultR: null,
    });
    expect(stopped.choices.errors).toBe(0);
    await http()
      .patch(`/api/bot/accounts/${bot.id}`)
      .set('Cookie', cookie)
      .send({ maxCalls: 300, isActive: true })
      .expect(200);
    await until(async () => (await detail()).daysLeft === 0);
    const finished = await detail();
    expect(finished.blockedBy).toBeNull();
    expect(
      finished.decisions.map((d: { action: string }) => d.action),
    ).not.toContain('CALL_LIMIT_REACHED');
    await http()
      .delete(`/api/bot/accounts/${bot.id}`)
      .set('Cookie', cookie)
      .expect(204);
  });

  it('lets a blind chat practise on past days', async () => {
    const { body: bot } = await post('/bot/accounts', {
      name: 'Blind chat',
      brain: 'EXTERNAL',
      isBlind: true,
      startDay: '2026-11-30',
    }).expect(201);
    expect(bot).toMatchObject({ brain: 'EXTERNAL', isBlind: true });
    const { body: estimate } = await get('/bot/estimate?startDay=2026-11-30');
    const pending = async () =>
      (await get('/bot/pending?kind=blind').expect(200)).body as {
        accountId: number;
        left: number;
        pattern: { id: string; facts: object } | null;
      }[];
    const patch = (body: object) =>
      http()
        .patch(`/api/bot/accounts/${bot.id}`)
        .set('Cookie', cookie)
        .send(body);
    // Later bars in the questions of a second bot would show this one what happened.
    const second = {
      name: 'Second blind chat',
      brain: 'EXTERNAL',
      isBlind: true,
      startDay: '2026-10-30',
    };
    const { body: refused } = await post('/bot/accounts', second).expect(409);
    expect(refused.message).toContain('Pause');
    await patch({ isActive: false }).expect(200);
    const { body: other } = await post('/bot/accounts', second).expect(201);
    await patch({ isActive: true }).expect(409);
    await http()
      .delete(`/api/bot/accounts/${other.id}`)
      .set('Cookie', cookie)
      .expect(204);
    await patch({ isActive: true }).expect(200);
    const { BotRunner } = jest.requireActual<
      typeof import('../src/bot/bot.runner')
    >('../src/bot/bot.runner');
    const runAll = jest.spyOn(app.get(BotRunner), 'runAll');
    const answers = `/bot/accounts/${bot.id}/decisions`;
    const answer = (id: string, more: object = {}) =>
      post(answers, { id, action: 'TAKE', reason: 'Strong volume', ...more });

    const [first] = await pending();
    expect(first).toMatchObject({
      accountId: bot.id,
      left: estimate.patterns,
    });
    const id = first.pattern!.id;
    for (const wrong of [
      { action: 'ERROR' },
      { reason: '  ' },
      { reason: 'x'.repeat(301) },
      { agent: 'x'.repeat(61) },
      { accountId: 1 },
    ])
      await answer(id, wrong).expect(400);
    await http()
      .post(`/api${answers}`)
      .send({ id, action: 'TAKE', reason: 'No login' })
      .expect(401);
    await http().get('/api/bot/pending?kind=blind').expect(401);
    await get('/bot/pending').expect(400);
    await answer(id, { agent: 'Claude' })
      .expect(201)
      .expect({ saved: true, left: estimate.patterns - 1 });
    await answer(id).expect(409);
    const { body: accounts } = await get('/bot/accounts');
    const rules = accounts.find((a: { brain: string }) => a.brain === 'RULES');
    await post(`/bot/accounts/${rules.id}/decisions`, {
      id,
      action: 'TAKE',
      reason: 'Not a chat bot',
    }).expect(400);
    await post('/bot/accounts/999/decisions', {
      id,
      action: 'TAKE',
      reason: 'No such bot',
    }).expect(404);

    const detail = async () => (await get(`/bot/accounts/${bot.id}`)).body;
    await until(async () => (await detail()).blockedBy !== null);
    const [waiting, answered] = (await detail()).decisions;
    expect(waiting).toMatchObject({
      action: 'WAITING_FOR_ANSWER',
      outcome: 'Not answered yet',
    });
    expect(answered).toMatchObject({ action: 'TAKE', reason: 'Strong volume' });
    for (
      let next = (await pending())[0];
      next.pattern;
      [next] = await pending()
    )
      await answer(next.pattern.id).expect(201);
    await until(async () => (await detail()).daysLeft === 0);
    // It would ask a busy AI again after every answer.
    expect(runAll).not.toHaveBeenCalled();
    runAll.mockRestore();
    const finished = await detail();
    expect(finished).toMatchObject({ note: null, blockedBy: null });
    expect(finished.choices.errors).toBe(0);
    expect(finished.check.problems).toEqual([]);
    // Not in the comparison of the AI bots: they would lose the patterns that this one was not asked.
    const { body: comparison } = await get('/bot/compare');
    expect(comparison.rows).toHaveLength(2);
    await http()
      .delete(`/api/bot/accounts/${bot.id}`)
      .set('Cookie', cookie)
      .expect(204);
  });

  it('starts an open chat bot only at the newest day', async () => {
    const wanted = { name: 'Open chat', brain: 'EXTERNAL' };
    const { body: refused } = await post('/bot/accounts', {
      ...wanted,
      startDay: '2026-11-30',
    }).expect(400);
    expect(refused.message).toContain('blind');
    await post('/bot/accounts', {
      ...wanted,
      brain: 'RULES',
      isBlind: true,
    }).expect(400);
    const { body: bot } = await post('/bot/accounts', wanted).expect(201);
    expect(bot).toMatchObject({ isBlind: false, startDay: '2026-12-24' });
    await get('/bot/pending?kind=open')
      .expect(200)
      .expect([
        { accountId: bot.id, name: 'Open chat', deadline: null, patterns: [] },
      ]);
    await http()
      .delete(`/api/bot/accounts/${bot.id}`)
      .set('Cookie', cookie)
      .expect(204);
  });

  it('serves stocks, candles, and the watchlist', async () => {
    const { body: stocks } = await get('/stocks').expect(200);
    expect(stocks).toHaveLength(50);
    expect(
      stocks.find((x: { symbol: string }) => x.symbol === 'M&M'),
    ).toMatchObject({ isWatched: false, day: '2026-12-24' });
    const { body } = await get('/candles?symbol=M%26M&limit=300').expect(200);
    expect(body.candles).toHaveLength(300);
    const days = body.candles.map((c: { day: string }) => c.day);
    expect(days).toEqual([...new Set(days)].sort());
    await get('/candles?symbol=NOPE').expect(404);
    await get('/candles?symbol=TCS&limit=5001').expect(400);
    for (let i = 0; i < 2; i++)
      await http()
        .put('/api/watchlist/M%26M')
        .set('Cookie', cookie)
        .expect(204);
    const watched = (await get('/stocks')).body.filter(
      (x: { isWatched: boolean }) => x.isWatched,
    );
    expect(watched.map((x: { symbol: string }) => x.symbol)).toEqual(['M&M']);
    for (let i = 0; i < 2; i++)
      await http()
        .delete('/api/watchlist/M%26M')
        .set('Cookie', cookie)
        .expect(204);
    await http().put('/api/watchlist/NOPE').set('Cookie', cookie).expect(404);
  });

  it('serves intraday candles, and says when the broker is needed', async () => {
    const { body: empty } = await get('/intraday?symbol=M%26M&tf=5m').expect(
      200,
    );
    expect(empty).toMatchObject({ candles: [], from: null, hasOlder: true });
    const { MarketDb } = jest.requireActual<
      typeof import('../src/market/intraday/market.db')
    >('../src/market/intraday/market.db');
    const start = Date.UTC(2026, 11, 24, 3, 45) / 1000;
    app.get(MarketDb).save(
      'M&M',
      [0, 1, 2, 3].map((i) => [start + i * 300, 10, 12, 9, 11, 5]),
      ['2026-12-24'],
    );
    const { body } = await get('/intraday?symbol=M%26M&tf=15m').expect(200);
    expect(body.candles.map((c: { time: number }) => c.time)).toEqual([
      start,
      start + 900,
    ]);
    expect(body.through).toBe('2026-12-24');
    await get('/intraday?symbol=M%26M&tf=1m').expect(400);
    await get('/intraday?symbol=NOPE&tf=5m').expect(404);
    const refused = await post('/intraday/load', { symbol: 'TCS' }).expect(400);
    expect(refused.body.message).toContain('Connect Angel One');
    await post('/intraday/check').expect(400);
    await get('/intraday/check')
      .expect(200)
      .expect({ progress: null, result: null });
  });

  it('lists patterns with their status and shape', async () => {
    const { body: all } = await get('/patterns?limit=2000').expect(200);
    const realId = 'STRICT:RELIANCE:BULL_FLAG:2025-12-19';
    const known = all.patterns.find((p: { id: string; pattern: string }) =>
      hasFixture ? p.id === realId : p.pattern === 'BULL_FLAG',
    );
    if (hasFixture) {
      expect(all.total).toBe(1926);
      expect(known.level).toBeCloseTo(1559.8, 6);
      expect(known.stop).toBeCloseTo(1517.6, 6);
    }
    const { body: open } = await get('/patterns?status=OPEN').expect(200);
    expect(open.total).toBeGreaterThan(0);
    for (const p of open.patterns)
      expect(['WAITING', 'ACTIVE']).toContain(p.status);
    const { body: shape } = await get(
      `/patterns/shape?id=${encodeURIComponent(known.id)}`,
    ).expect(200);
    expect(shape.points.map((p: { label: string }) => p.label)).toEqual([
      'base',
      'pole',
      'flagLow',
    ]);
    expect(
      shape.startDay < shape.points[0].day ||
        shape.startDay === shape.points[0].day,
    ).toBe(true);
    await get('/patterns/shape?id=nope').expect(404);
    await get('/patterns?pattern=HEAD').expect(400);
  });

  it('keeps a journal of own trades', async () => {
    const { body: stocks } = await get('/stocks');
    const close = stocks.find(
      (x: { symbol: string }) => x.symbol === 'TCS',
    ).close;
    const plan = {
      symbol: 'TCS',
      qty: 5,
      entry: close,
      stop: close * 0.95,
      target: close * 1.1,
    };
    await post('/journal', { ...plan, stop: close * 1.01 }).expect(400);
    await post('/journal', { ...plan, qty: 1.5 }).expect(400);
    const { body: trade } = await post('/journal', {
      ...plan,
      notes: 'Test',
    }).expect(201);
    const news = `/journal/${trade.id}/news`;
    for (const link of ['javascript:alert(1)', 'example.com', 'ftp://a.com/b'])
      await post(news, { text: 'Bad link', link }).expect(400);
    await post(news, { text: '  ' }).expect(400);
    const { body: told } = await post(news, {
      text: 'Good results',
      link: 'https://example.com/results',
    }).expect(201);
    expect(told.news).toMatchObject([{ text: 'Good results' }]);
    await http()
      .patch(`/api/journal/${trade.id}`)
      .set('Cookie', cookie)
      .send({ exitPrice: close * 1.05 })
      .expect(200);
    await http()
      .patch(`/api/journal/${trade.id}`)
      .set('Cookie', cookie)
      .send({ stop: close * 0.9 })
      .expect(409);
    await http()
      .delete(`/api/journal/${trade.id}`)
      .set('Cookie', cookie)
      .expect(409);
    const { body } = await get('/journal').expect(200);
    expect(body.stats.trades).toBe(1);
    expect(body.comparison.rows[0]).toMatchObject({
      name: 'You',
      isYou: true,
      trades: 1,
    });
  });

  it('runs, saves, and deletes a backtest', async () => {
    await post('/backtests', { from: '2025-01-01', to: '2024-01-01' }).expect(
      400,
    );
    await post('/backtests', { from: '2001-01-01', to: '2002-01-01' }).expect(
      422,
    );
    const { body: run } = await post('/backtests', {
      pattern: 'BULL_FLAG',
      from: '2017-01-01',
      to: '2026-12-31',
    }).expect(201);
    expect(run.found).toBeGreaterThan(50);
    if (hasFixture) {
      expect(run).toMatchObject({ found: 854, verdict: 'NO_EDGE' });
      expect(run.metrics.avgR).toBeCloseTo(-0.049, 2);
      expect(Math.abs(run.foundInShuffled / 775 - 1)).toBeLessThan(0.1);
    }
    const { body: again } = await get(`/backtests/${run.id}`).expect(200);
    expect(again).toEqual(run);
    expect((await get('/backtests')).body[0].trades).toBeUndefined();
    await http()
      .delete(`/api/backtests/${run.id}`)
      .set('Cookie', cookie)
      .expect(204);
    await get(`/backtests/${run.id}`).expect(404);
  });

  it('exports the whole training file', async () => {
    const file = await get('/training/export')
      .buffer(true)
      .parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
      })
      .expect(200);
    expect(file.headers['content-disposition']).toContain(
      'volttrade-training.jsonl',
    );
    const text = (file.body as Buffer).toString();
    expect(JSON.parse(text.slice(0, text.indexOf('\n')))).toMatchObject({
      type: 'meta',
      version: 1,
    });
    expect(text).not.toContain(KEY);
  });

  it('hands out all data in one file, and takes it back in', async () => {
    const { body: file } = await get('/transfer/export')
      .buffer(true)
      .parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
      })
      .expect(200);
    const upload = (content: Buffer) =>
      http()
        .post('/api/transfer/import')
        .set('Cookie', cookie)
        .set('Content-Type', 'application/octet-stream')
        .send(content);
    await upload(Buffer.from('hello')).expect(400);
    await get('/transfer').expect(200).expect({ pending: null });
    const { body } = await upload(file as Buffer).expect(200);
    expect(body.pending).toMatchObject({ bots: 6, journalTrades: 1 });
    await http()
      .delete('/api/transfer/import')
      .set('Cookie', cookie)
      .expect(204);
    await get('/transfer').expect({ pending: null });
    await http().get('/api/transfer/export').expect(401);
  });

  it('explains what is missing before connecting Angel One', async () => {
    const reply = await post('/broker/session', {
      pin: '1234',
      totp: '123456',
    }).expect(400);
    expect(reply.body.message).toContain('ANGEL_API_KEY');
    await post('/broker/session', { pin: '1234', totp: '12' }).expect(400);
  });

  it('blocks guessing after 5 wrong passwords, even in parallel', async () => {
    const tries = Array.from({ length: 7 }, () =>
      http()
        .post('/api/auth/login')
        .send({ username: 'me', password: 'wrong password' }),
    );
    const codes = (await Promise.all(tries)).map((r) => r.status).sort();
    expect(codes).toEqual([401, 401, 401, 401, 401, 429, 429]);
    await http()
      .post('/api/auth/login')
      .send({ username: 'me', password: PASSWORD })
      .expect(429);
  });
});
