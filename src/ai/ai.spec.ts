import { createServer, Server } from 'http';
import type { AddressInfo } from 'net';
import { checkDecision, createClient, LlmResult } from './llm.client';
import { buildInput, FinishedCase, mostSimilar } from './prompt';
import { checkUrl } from './providers.service';
import { decrypt, encrypt } from './secret-box';
import type { TrainingCase } from '../training/training.store';

const KEY = 'secret-key-12345';

describe('secret box', () => {
  const secret = 'ab'.repeat(32);
  it('opens only an unchanged box, and never makes the same box twice', () => {
    const box = encrypt(KEY, secret);
    expect(decrypt(box, secret)).toBe(KEY);
    expect(encrypt(KEY, secret)).not.toBe(box);
    expect(box).not.toContain(KEY);
    expect(() =>
      decrypt(box.slice(0, -1) + (box.endsWith('0') ? '1' : '0'), secret),
    ).toThrow();
  });
});

describe('provider address', () => {
  it('allows https and this PC only', () => {
    expect(
      checkUrl('OPENAI_COMPATIBLE', 'http://localhost:11434/v1'),
    ).toBeTruthy();
    expect(
      checkUrl('OPENAI_COMPATIBLE', 'https://api.openai.com/v1'),
    ).toBeTruthy();
    for (const bad of [
      'http://example.com',
      'http://localhost.example.com',
      'ftp://localhost',
      'nonsense',
      undefined,
    ])
      expect(() => checkUrl('OPENAI_COMPATIBLE', bad)).toThrow();
  });
});

describe('AI answers', () => {
  let server: Server;
  let url: string;
  let replies: { status?: number; body: unknown }[] = [];
  let requests: { path: string; auth?: string; body: Record<string, any> }[] =
    [];
  beforeAll(async () => {
    server = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk: Buffer) => (text += chunk.toString()));
      request.on('end', () => {
        requests.push({
          path: request.url!,
          auth: request.headers.authorization,
          body: text ? (JSON.parse(text) as Record<string, any>) : {},
        });
        const reply = replies.length > 1 ? replies.shift()! : replies[0];
        response.writeHead(reply.status ?? 200, {
          'Content-Type': 'application/json',
          'retry-after-ms': '1',
        });
        response.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());
  beforeEach(() => (requests = []));

  const chat = (content: string | null, more: object = {}) => ({
    id: 'x',
    object: 'chat.completion',
    created: 1,
    model: 'm',
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content, refusal: null },
        ...more,
      },
    ],
    usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 },
  });
  const good = '{"action":"SKIP","confidence":61,"reason":"Weak volume."}';
  const ask = (...r: typeof replies): Promise<LlmResult> => {
    replies = r;
    return createClient({
      kind: 'OPENAI_COMPATIBLE',
      baseUrl: url,
      apiKey: KEY,
    }).decide('gemini-x', 'system', { a: 1 });
  };

  it('reads a good answer and sends the key and schema', async () => {
    expect(await ask({ body: chat(good) })).toEqual({
      ok: true,
      decision: { action: 'SKIP', confidence: 61, reason: 'Weak volume.' },
      tokensIn: 900,
      tokensOut: 40,
    });
    expect(requests[0]).toMatchObject({
      path: '/chat/completions',
      auth: `Bearer ${KEY}`,
    });
    expect(requests[0].body.response_format.type).toBe('json_schema');
  });
  it('accepts JSON inside a code block', async () => {
    expect(
      await ask({ body: chat('```json\n' + good + '\n```') }),
    ).toMatchObject({ ok: true });
  });
  it('tries plain JSON once if the schema is not supported', async () => {
    const result = await ask(
      {
        status: 400,
        body: {
          error: { message: 'response_format json_schema not supported' },
        },
      },
      { body: chat(good) },
    );
    expect(result.ok).toBe(true);
    expect(requests.map((r) => r.body.response_format.type)).toEqual([
      'json_schema',
      'json_object',
    ]);
  });
  it('remembers that a model does not support the schema', async () => {
    const client = () =>
      createClient({ kind: 'OPENAI_COMPATIBLE', baseUrl: url, apiKey: KEY });
    replies = [
      { status: 400, body: { error: { message: 'no response_format' } } },
      { body: chat(good) },
    ];
    await client().decide('plain-model', 's', {});
    // The bots make a new client for every pattern. A second request each time would use up a free limit twice as fast.
    expect((await client().decide('plain-model', 's', {})).ok).toBe(true);
    await client().decide('other-model', 's', {});
    expect(
      requests.map((r) => [r.body.model, r.body.response_format.type]),
    ).toEqual([
      ['plain-model', 'json_schema'],
      ['plain-model', 'json_object'],
      ['plain-model', 'json_object'],
      ['other-model', 'json_schema'],
    ]);
  });
  it.each<[string, { status?: number; body: unknown }, string]>([
    [
      'a bad key',
      { status: 401, body: { error: { message: `Bad key ${KEY}` } } },
      'CONFIG',
    ],
    [
      "Gemini's bad key",
      {
        status: 400,
        body: {
          error: { message: 'API key not valid. Please pass a valid API key.' },
        },
      },
      'CONFIG',
    ],
    [
      'an unknown model',
      { status: 404, body: { error: { message: 'no such model' } } },
      'CONFIG',
    ],
    [
      'too many requests',
      { status: 429, body: { error: { message: 'quota' } } },
      'UNAVAILABLE',
    ],
    ['a server problem', { status: 503, body: {} }, 'UNAVAILABLE'],
    [
      'a refusal',
      {
        body: chat(null, {
          message: { role: 'assistant', content: null, refusal: 'no' },
        }),
      },
      'REFUSED',
    ],
    [
      'a cut-off answer',
      { body: chat('{"act', { finish_reason: 'length' }) },
      'BAD_ANSWER',
    ],
    ['text instead of JSON', { body: chat('Buy it!') }, 'BAD_ANSWER'],
    ['no choices', { body: { ...chat(good), choices: [] } }, 'BAD_ANSWER'],
  ])('sorts out %s', async (_name, reply, kind) => {
    const result = await ask(reply);
    expect(result).toMatchObject({ ok: false, kind });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
  it.each<[string, unknown]>([
    [
      'its message',
      { error: { message: 'Limit reached on requests per day (RPD)' } },
    ],
    [
      // Gemini wraps its error in a list, and names the quota only in the details.
      "Gemini's details",
      [
        {
          error: {
            code: 429,
            message: 'You exceeded your current quota.',
            details: [
              {
                violations: [
                  { quotaId: 'GenerateRequestsPerDayPerProjectPerModel' },
                ],
              },
            ],
          },
        },
      ],
    ],
  ])('knows a daily limit from %s', async (_name, body) => {
    const result = await ask({ status: 429, body });
    expect(result).toMatchObject({
      kind: 'UNAVAILABLE',
      isRateLimit: true,
      isDailyLimit: true,
    });
    expect(!result.ok && result.message).toMatch(/daily limit.*(RPD|quota)/i);
  });
  it('does not call a limit per minute a daily one', async () => {
    const result = await ask({
      status: 429,
      body: [
        {
          error: {
            message: 'Quota exceeded',
            details: [{ quotaId: 'GenerateRequestsPerMinutePerProject' }],
          },
        },
      ],
    });
    expect(result).toMatchObject({
      isRateLimit: true,
      message: expect.stringContaining('Quota exceeded'),
    });
    expect(result).not.toHaveProperty('isDailyLimit');
  });
  it('reports a service that is not running', async () => {
    const client = createClient({
      kind: 'OPENAI_COMPATIBLE',
      baseUrl: 'http://127.0.0.1:1',
    });
    expect(await client.decide('m', 's', {})).toMatchObject({
      ok: false,
      kind: 'UNAVAILABLE',
    });
  });
  it('talks to Claude in its own format', async () => {
    const claude = (stop: string) => ({
      body: {
        id: 'x',
        type: 'message',
        role: 'assistant',
        model: 'c',
        content: [{ type: 'text', text: good }],
        stop_reason: stop,
        usage: { input_tokens: 9, output_tokens: 4 },
      },
    });
    const client = createClient({
      kind: 'ANTHROPIC',
      baseUrl: url,
      apiKey: KEY,
    });
    replies = [claude('end_turn')];
    expect(await client.decide('c', 's', {})).toMatchObject({
      ok: true,
      tokensIn: 9,
    });
    expect(requests[0].path).toBe('/v1/messages');
    for (const [stop, kind] of [
      ['refusal', 'REFUSED'],
      ['max_tokens', 'BAD_ANSWER'],
      ['schema_enforcement_failed', 'BAD_ANSWER'],
    ]) {
      replies = [claude(stop)];
      expect(await client.decide('c', 's', {})).toMatchObject({
        ok: false,
        kind,
      });
    }
  });
  it('rejects a confidence outside 0 to 100 and shortens long reasons', () => {
    const check = (confidence: number, reason: string) =>
      checkDecision({
        value: { action: 'TAKE', confidence, reason },
        tokensIn: 0,
        tokensOut: 0,
      });
    expect(check(250, '')).toMatchObject({ kind: 'BAD_ANSWER' });
    const long = check(1, 'x'.repeat(999));
    expect(long.ok && long.decision.reason.length).toBe(300);
  });
});

describe('what the AI sees', () => {
  const item = (n: number, r = 1): FinishedCase => ({
    id: `STRICT:RELIANCE:BULL_FLAG:2025-01-${String(n).padStart(2, '0')}`,
    symbol: 'RELIANCE',
    set: 'STRICT',
    pattern: 'BULL_FLAG',
    day: `2025-01-${String(n).padStart(2, '0')}`,
    windowLength: 20,
    matchScore: 60,
    level: 99,
    stop: 95,
    target: 110,
    features: Array.from({ length: 20 }, () => n),
    market: { above50: 0.6, return20: 0.01, return60: 0.04 },
    bars: Array.from({ length: 60 }, () => [99, 101, 98, 100, 1]),
    result: {
      r,
      reason: 'TARGET',
      exitDay: '2025-02-01',
      knownDay: '2025-02-10',
    },
  });
  const current: TrainingCase = { ...item(20), result: null };

  it('has no stock name and no date', () => {
    const decisions = [
      {
        caseId: item(1).id,
        accountId: 1,
        brain: 'AI',
        action: 'TAKE',
        reason: '',
        at: '',
      } as const,
    ];
    const input = buildInput(
      current,
      [item(1, 2), item(2, -1)],
      decisions,
    ) as Record<string, any>;
    const text = JSON.stringify(input);
    expect(text).not.toMatch(/RELIANCE|20\d\d-\d\d/);
    expect(input.pastResults).toEqual({ trades: 2, winRatePct: 50, avgR: 0.5 });
    expect(input.earlierDecisions.TAKE).toEqual({
      trades: 1,
      winRatePct: 100,
      avgR: 2,
    });
    expect(input.barsOldestFirst.rows).toHaveLength(60);
  });
  it('picks the closest earlier trades', () => {
    const pool = [1, 5, 18, 21, 28].map((n) => item(n));
    expect(mostSimilar(current, pool, 2).map((c) => c.features[5])).toEqual([
      21, 18,
    ]);
  });
});
