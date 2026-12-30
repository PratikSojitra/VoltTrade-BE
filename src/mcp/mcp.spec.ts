import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { apiFromEnv, VoltTradeApi } from './api';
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
async function connect(cookie: string | undefined = TOKEN) {
  const server = createMcpServer(new VoltTradeApi(BASE, cookie));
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
    for (const file of readdirSync(__dirname).filter(
      (f) => !f.endsWith('.spec.ts'),
    ))
      expect(readFileSync(join(__dirname, file), 'utf8')).not.toMatch(
        /broker\/|'(POST|PUT|PATCH|DELETE)'|console\.log/,
      );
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

  it('refuses a damaged cookie without repeating it', () => {
    const wrong = `${TOKEN}; other=1`;
    expect(() => apiFromEnv({ VOLTTRADE_SESSION_COOKIE: wrong })).toThrow(
      /^(?!.*a1a1).*VOLTTRADE_SESSION_COOKIE/,
    );
  });
});
