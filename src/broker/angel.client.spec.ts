import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { dataPath } from '../storage/json-file';
import {
  AngelClient,
  BrokerDisconnectedError,
  BrokerError,
} from './angel.client';

const reply = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status });
const ok = (data: unknown) =>
  reply({ status: true, message: 'SUCCESS', errorcode: '', data });

describe('AngelClient', () => {
  let client: AngelClient;
  let fetchMock: jest.SpyInstance;
  const waits: number[] = [];
  beforeEach(async () => {
    process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'volttrade-'));
    process.env.ANGEL_API_KEY = 'api-key-1';
    process.env.ANGEL_CLIENT_CODE = 'A1';
    waits.length = 0;
    client = new AngelClient();
    client.wait = (ms) => Promise.resolve(waits.push(ms));
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(() => Promise.resolve(ok({ jwtToken: 'jwt-1' })));
    await client.login('4321', '123456');
    fetchMock.mockClear();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  const respond = (...replies: Response[]) => {
    for (const r of replies)
      fetchMock.mockImplementationOnce(() => Promise.resolve(r));
  };

  it('blocks every path except login, logout, and candles', async () => {
    const post = (
      client as unknown as {
        post(p: string, b: object, t: string): Promise<unknown>;
      }
    ).post.bind(client);
    await expect(
      post('/rest/secure/angelbroking/order/v1/placeOrder', {}, 'x'),
    ).rejects.toThrow('Blocked');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('saves the session but never the PIN or code', () => {
    const saved = readFileSync(dataPath('angel-session.json'), 'utf8');
    expect(saved).toContain('jwt-1');
    expect(saved).not.toMatch(/4321|123456/);
    expect(client.isConnected).toBe(true);
  });
  it('forgets the session after midnight in India', async () => {
    jest.useFakeTimers({ now: Date.now() + 86_400_000 });
    expect(client.isConnected).toBe(false);
    await expect(
      client.dailyCandles('1', '2026-01-01', '2026-01-02'),
    ).rejects.toThrow(BrokerDisconnectedError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('returns candles oldest first and splits long ranges', async () => {
    respond(
      ok([
        ['2017-01-03T00:00:00+05:30', 2, 2, 2, 2, 5],
        ['2017-01-02T00:00:00+05:30', 1, 1, 1, 1, 5],
      ]),
      ok(null),
    );
    const rows = await client.dailyCandles('1', '2017-01-02', '2024-01-01');
    expect(rows.map((r) => r[0])).toEqual(['2017-01-02', '2017-01-03']);
    const bodies = fetchMock.mock.calls.map(
      (c) =>
        JSON.parse((c[1] as RequestInit).body as string) as Record<
          string,
          string
        >,
    );
    expect(bodies.map((b) => [b.fromdate, b.todate])).toEqual([
      ['2017-01-02 00:00', '2022-06-24 23:59'],
      ['2022-06-25 00:00', '2024-01-01 23:59'],
    ]);
    expect(waits.some((ms) => ms > 1500)).toBe(true);
  });
  it('returns 5-minute candles with their time in one request', async () => {
    respond(
      ok([
        ['2026-12-24T09:20:00+05:30', 2, 2, 2, 2, 5],
        ['2026-12-24T09:15:00+05:30', 1, 1, 1, 1, 5],
      ]),
    );
    const rows = await client.intradayCandles('7', '2026-12-01', '2026-12-24');
    const start = Date.UTC(2026, 11, 24, 3, 45) / 1000;
    expect(rows).toEqual([
      [start, 1, 1, 1, 1, 5],
      [start + 300, 2, 2, 2, 2, 5],
    ]);
    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(request.body as string)).toEqual({
      exchange: 'NSE',
      symboltoken: '7',
      interval: 'FIVE_MINUTE',
      fromdate: '2026-12-01 09:15',
      todate: '2026-12-24 15:30',
    });
  });
  it('treats an error with HTTP 200 as an error', async () => {
    respond(
      reply({
        status: false,
        message: 'Symbol not found',
        errorcode: 'AB1009',
      }),
    );
    await expect(
      client.dailyCandles('1', '2026-01-01', '2026-01-02'),
    ).rejects.toThrow('Symbol not found');
  });
  it('drops the session when Angel One says it ended', async () => {
    respond(
      reply({ status: false, message: 'Invalid Token', errorcode: 'AG8001' }),
    );
    await expect(
      client.dailyCandles('1', '2026-01-01', '2026-01-02'),
    ).rejects.toThrow(BrokerDisconnectedError);
    expect(client.isConnected).toBe(false);
  });
  it('waits a minute after too many requests', async () => {
    respond(reply({}, 403), ok([]));
    await client.dailyCandles('1', '2026-01-01', '2026-01-02');
    expect(waits).toContain(60_000);
    expect(client.refusals).toBe(1);
  });
  it('never repeats a failed login', async () => {
    respond(reply({}, 500));
    await expect(client.login('4321', '000000')).rejects.toThrow(BrokerError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
