import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { TASK } from '../ai/prompt';
import { apiFromEnv, modeFromEnv, VoltTradeApi } from './api';
import type { Mode } from './api';
import { createMcpServer } from './server';

const TOKEN = 'a1'.repeat(32);
const BASE = 'http://127.0.0.1:4000/api';

/** Stands in for the backend. No test here opens a connection. */
let replies: { status?: number; body?: unknown }[] = [];
const fetchMock = jest.fn((url: string, options: RequestInit) => {
  void url;
  void options;
  const { status = 200, body } = replies.shift() ?? { body: {} };
  return Promise.resolve(
    new Response(body === undefined ? null : JSON.stringify(body), { status }),
  );
});
const urls = () => fetchMock.mock.calls.map(([url]) => String(url));

let client: Client;
async function connect(mode?: Mode) {
  const server = createMcpServer(new VoltTradeApi(BASE, TOKEN), mode);
  const [here, there] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(there), client.connect(here)]);
}
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const [{ text }] = result.content as { text: string }[];
  return { isError: result.isError === true, text };
}

beforeEach(async () => {
  replies = [];
  fetchMock.mockClear();
  global.fetch = fetchMock;
  await connect();
});
const realFetch = global.fetch;
afterEach(() => client.close());
afterAll(() => (global.fetch = realFetch));

describe('MCP tools', () => {
  it.each([
    ['get_status', {}, '/status'],
    ['get_day_summary', {}, '/summary'],
    ['get_stocks', {}, '/stocks'],
    ['get_bot_accounts', {}, '/bot/accounts'],
    ['get_bot_compare', {}, '/bot/compare'],
    ['get_journal', {}, '/journal'],
    ['get_backtests', {}, '/backtests'],
  ])('%s asks the matching route', async (name, args, path) => {
    replies = [{ body: { hello: 1 } }];
    expect(await call(name, args)).toEqual({
      isError: false,
      text: '{"hello":1}',
    });
    expect(urls()).toEqual([BASE + path]);
  });

  it('offers only tools that read', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_active_patterns',
      'get_backtests',
      'get_bot_accounts',
      'get_bot_compare',
      'get_bot_details',
      'get_candles',
      'get_day_summary',
      'get_journal',
      'get_pattern_shape',
      'get_status',
      'get_stocks',
    ]);
    for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(true);
    const code = readdirSync(__dirname)
      .filter((f) => !f.endsWith('.spec.ts'))
      .map((f) => readFileSync(join(__dirname, f), 'utf8'))
      .join('\n');
    expect(code).not.toMatch(/broker\/|'(PUT|PATCH|DELETE)'|console\.log/);
    // The one request that writes: a paper decision.
    expect(code.match(/POST/g)).toHaveLength(1);
  });

  it.each([
    ['M&M', 'M%26M'],
    ['BAJAJ-AUTO', 'BAJAJ-AUTO'],
    [' m&m ', 'M%26M'],
  ])('encodes the symbol %s', async (symbol, encoded) => {
    replies = [{ body: { symbol, name: 'x', candles: [] } }];
    await call('get_candles', { symbol, limit: 5 });
    expect(urls()).toEqual([`${BASE}/candles?symbol=${encoded}&limit=5`]);
    expect(new URL(urls()[0]).searchParams.get('symbol')).toBe(
      symbol.trim().toUpperCase(),
    );
  });

  it('returns the last candles before a day', async () => {
    const candles = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
    replies = [
      { body: { symbol: 'TCS', candles: candles.map((day) => ({ day })) } },
    ];
    const { text } = await call('get_candles', {
      symbol: 'TCS',
      tf: '1d',
      limit: 2,
      before: '2026-12-24',
    });
    expect(JSON.parse(text)).toEqual({
      symbol: 'TCS',
      candles: [{ day: '2026-12-22' }, { day: '2026-12-23' }],
    });
    // The backend knows neither `before` nor `tf`, and refuses what it does not know.
    expect(urls()).toEqual([`${BASE}/candles?symbol=TCS&limit=5000`]);
  });

  it('refuses intraday candles, which do not exist yet', async () => {
    const { isError } = await call('get_candles', { symbol: 'TCS', tf: '5m' });
    expect(isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists open patterns unless another status is asked for', async () => {
    await call('get_active_patterns');
    await call('get_active_patterns', {
      pattern: 'BULL_FLAG',
      symbol: 'M&M',
      status: 'TARGET',
      minScore: 70,
      tf: '1d',
      limit: 3,
    });
    await call('get_active_patterns', { status: 'ALL' });
    expect(urls()).toEqual([
      `${BASE}/patterns?status=OPEN&limit=50`,
      `${BASE}/patterns?symbol=M%26M&pattern=BULL_FLAG&status=TARGET&minScore=70&limit=3`,
      `${BASE}/patterns?limit=50`,
    ]);
  });

  it('gets a shape by id, or the newest one of a stock', async () => {
    const id = 'STRICT:M&M:BULL_FLAG:2025-12-19';
    const shape = `${BASE}/patterns/shape?id=STRICT%3AM%26M%3ABULL_FLAG%3A2025-12-19`;
    await call('get_pattern_shape', { id });
    expect(urls()).toEqual([shape]);
    fetchMock.mockClear();
    replies = [{ body: { total: 9, patterns: [{ id }] } }, { body: { id } }];
    await call('get_pattern_shape', { symbol: 'M&M' });
    expect(urls()).toEqual([`${BASE}/patterns?symbol=M%26M&limit=1`, shape]);
    replies = [{ body: { total: 0, patterns: [] } }];
    expect(await call('get_pattern_shape', { symbol: 'TCS' })).toMatchObject({
      isError: true,
      text: expect.stringContaining('No pattern'),
    });
    expect(await call('get_pattern_shape')).toMatchObject({ isError: true });
  });

  it('explains the decisions and trades of one bot', async () => {
    const decision = (day: string, symbol: string, action: string) => ({
      day,
      symbol,
      action,
    });
    const body = {
      id: 7,
      name: 'Gemini bot',
      values: [{ day: 'x', value: 1 }],
      hold: [{ day: 'x', value: 1 }],
      trades: [{ symbol: 'M&M' }, { symbol: 'TCS' }],
      decisions: [
        decision('3', 'TCS', 'SKIP'),
        decision('2', 'M&M', 'SKIP'),
        decision('1', 'TCS', 'TAKE'),
      ],
    };
    replies = [{ body }, { body }];
    const all = JSON.parse((await call('get_bot_details', { id: 7 })).text);
    // The value of every day would fill the chat and answers nothing.
    expect(all).toEqual({
      id: 7,
      name: 'Gemini bot',
      trades: body.trades,
      decisions: body.decisions,
      found: { trades: 2, decisions: 3 },
    });
    const some = await call('get_bot_details', {
      id: 7,
      symbol: 'tcs',
      action: 'SKIP',
      limit: 1,
    });
    expect(JSON.parse(some.text)).toMatchObject({
      trades: [{ symbol: 'TCS' }],
      decisions: [{ day: '3' }],
      found: { trades: 1, decisions: 1 },
    });
    expect(urls()[0]).toBe(`${BASE}/bot/accounts/7`);
  });

  it('says that a stock is unknown instead of "no patterns"', async () => {
    const unknown = 'RELIANC is not in the Nifty 50 list';
    for (const tool of ['get_active_patterns', 'get_pattern_shape']) {
      replies = [
        { body: { total: 0, patterns: [] } },
        { status: 404, body: { message: unknown } },
      ];
      expect(await call(tool, { symbol: 'RELIANC' })).toEqual({
        isError: true,
        text: unknown,
      });
    }
  });

  it('cuts the noise from long numbers', async () => {
    replies = [{ body: [{ change: 26.800000000000182, qty: 5, r: -1e-9 }] }];
    expect((await call('get_stocks')).text).toBe(
      '[{"change":26.8,"qty":5,"r":0}]',
    );
  });

  it('explains an empty comparison', async () => {
    replies = [{ body: undefined }];
    const { isError, text } = await call('get_bot_compare');
    expect(isError).toBe(false);
    expect(text).toContain('two AI bots');
  });
});

describe('MCP tools for a chat bot', () => {
  const ID = '5f0c9a1e-0000-4000-8000-000000000000';
  const names = async () => (await client.listTools()).tools.map((t) => t.name);
  const reconnect = async (mode: Mode) => {
    const before = await names();
    await client.close();
    await connect(mode);
    return before;
  };

  it('adds two tools for an open bot', async () => {
    const reading = await reconnect('open');
    expect(await names()).toEqual([
      ...reading,
      'get_pending_decisions',
      'submit_paper_decision',
    ]);
    replies = [{ body: [{ accountId: 4, patterns: [] }] }];
    expect((await call('get_pending_decisions')).text).toBe(
      '[{"accountId":4,"patterns":[]}]',
    );
    expect(urls()).toEqual([`${BASE}/bot/pending?kind=open`]);
  });

  it('gives a blind chat nothing to look things up with', async () => {
    await reconnect('blind');
    expect(await names()).toEqual([
      'get_pending_decisions',
      'submit_paper_decision',
    ]);
    await call('get_pending_decisions');
    expect(urls()).toEqual([`${BASE}/bot/pending?kind=blind`]);
    expect(await call('get_candles', { symbol: 'TCS' })).toMatchObject({
      isError: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks a blind chat the same question as an AI bot', async () => {
    await reconnect('blind');
    const { tools } = await client.listTools();
    expect(tools[0].description).toContain(TASK);
  });

  it.each(['open', 'blind'] as const)(
    'sends a decision to its one route in the mode %s',
    async (mode) => {
      await reconnect(mode);
      replies = [{ status: 201, body: { saved: true, left: 3 } }];
      const decision = { id: ID, action: 'TAKE', reason: 'Strong volume' };
      expect(
        await call('submit_paper_decision', {
          accountId: 4,
          ...decision,
          agent: 'Claude Desktop',
        }),
      ).toEqual({ isError: false, text: '{"saved":true,"left":3}' });
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toBe(`${BASE}/bot/accounts/4/decisions`);
      expect(options).toMatchObject({
        method: 'POST',
        redirect: 'error',
        headers: {
          Cookie: `vt_session=${TOKEN}`,
          'Content-Type': 'application/json',
        },
      });
      expect(JSON.parse(options.body as string)).toEqual({
        ...decision,
        agent: 'Claude Desktop',
      });
    },
  );

  it.each([
    { accountId: 4, id: ID, action: 'ERROR', reason: 'x' },
    { accountId: '4/../5', id: ID, action: 'TAKE', reason: 'x' },
    { accountId: 4, id: ID, action: 'TAKE' },
  ])('refuses the decision %j before it is sent', async (decision) => {
    await reconnect('open');
    expect((await call('submit_paper_decision', decision)).isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes on why a decision was refused', async () => {
    await reconnect('open');
    replies = [{ status: 409, body: { message: 'This bot is paused' } }];
    expect(
      await call('submit_paper_decision', {
        accountId: 4,
        id: ID,
        action: 'SKIP',
        reason: 'x',
      }),
    ).toEqual({ isError: true, text: 'This bot is paused' });
  });

  it('says truthfully in each mode whether it can change something', async () => {
    const annotations = async () =>
      (await client.listTools()).tools.find(
        (t) => t.name === 'submit_paper_decision',
      )?.annotations;
    expect(client.getInstructions()).toContain('no tool can');
    for (const mode of ['open', 'blind'] as const) {
      await reconnect(mode);
      expect(client.getInstructions()).not.toContain('no tool can');
      expect(client.getInstructions()).toContain('final');
      expect(await annotations()).toMatchObject({ readOnlyHint: false });
    }
  });
});

describe('MCP login and errors', () => {
  it('sends the session cookie, and never follows a redirect with it', async () => {
    await call('get_status');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: { Cookie: `vt_session=${TOKEN}` },
    });
  });

  it('says how to log in, without showing the cookie', async () => {
    replies = [{ status: 401, body: { message: 'Log in first' } }];
    const { isError, text } = await call('get_status');
    expect(isError).toBe(true);
    expect(text).toContain('VOLTTRADE_SESSION_COOKIE');
    expect(text).not.toContain(TOKEN);
  });

  it('passes on the message of the backend', async () => {
    replies = [
      { status: 404, body: { message: 'NOPE is not in the Nifty 50 list' } },
    ];
    expect(await call('get_candles', { symbol: 'NOPE' })).toEqual({
      isError: true,
      text: 'NOPE is not in the Nifty 50 list',
    });
  });

  it('says when VoltTrade is not running', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await call('get_status')).toMatchObject({
      isError: true,
      text: expect.stringContaining('not running'),
    });
  });
});

describe('MCP settings', () => {
  const start = async (env: Record<string, string>) => {
    await apiFromEnv(env).get('/status');
    const [url, options] = fetchMock.mock.calls[0];
    return { url, cookie: (options.headers as Record<string, string>).Cookie };
  };

  it('uses this PC and no cookie by default', async () => {
    expect(await start({})).toEqual({ url: `${BASE}/status` });
  });

  it('accepts another port, and the cookie with or without its name', async () => {
    expect(
      await start({
        VOLTTRADE_API_URL: 'http://localhost:4001/api/',
        VOLTTRADE_SESSION_COOKIE: ` vt_session=${TOKEN} `,
      }),
    ).toEqual({
      url: 'http://localhost:4001/api/status',
      cookie: `vt_session=${TOKEN}`,
    });
  });

  it.each([
    'https://example.com/api',
    'http://192.168.1.5:4000/api',
    'http://127.0.0.1.example.com/api',
    'http://me:secret@127.0.0.1:4000/api',
    'nonsense',
  ])('never sends the cookie to %s', (url) => {
    expect(() => apiFromEnv({ VOLTTRADE_API_URL: url })).toThrow(
      'VOLTTRADE_API_URL',
    );
  });

  it('reads only, unless another mode is chosen', () => {
    expect(modeFromEnv({})).toBe('read');
    expect(modeFromEnv({ VOLTTRADE_MCP_MODE: '' })).toBe('read');
    expect(modeFromEnv({ VOLTTRADE_MCP_MODE: ' Blind ' })).toBe('blind');
    expect(modeFromEnv({ VOLTTRADE_MCP_MODE: 'open' })).toBe('open');
    expect(() => modeFromEnv({ VOLTTRADE_MCP_MODE: 'write' })).toThrow(
      'read, open, or blind',
    );
  });

  it('refuses a damaged cookie without repeating it', () => {
    const wrong = `${TOKEN}; other=1`;
    expect(() => apiFromEnv({ VOLTTRADE_SESSION_COOKIE: wrong })).toThrow(
      /^(?!.*a1a1).*VOLTTRADE_SESSION_COOKIE/,
    );
  });
});
