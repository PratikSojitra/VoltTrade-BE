import { Injectable } from '@nestjs/common';
import { networkInterfaces } from 'os';
import { addDays, istNow } from '../market/ist';
import type { Row } from '../market/adjustment';
import type { IntradayRow } from '../market/intraday/session';
import { readJson, writeJson } from '../storage/json-file';

const HOST = 'https://apiconnect.angelone.in';
const PATHS = {
  login: '/rest/auth/angelbroking/user/v1/loginByPassword',
  logout: '/rest/secure/angelbroking/user/v1/logout',
  candles: '/rest/secure/angelbroking/historical/v1/getCandleData',
} as const;
/** An Angel One session can place real orders, so no other path may ever be called. */
const ALLOWED: readonly string[] = Object.values(PATHS);

const SESSION_FILE = 'angel-session.json';
const SESSION_ENDED = ['AG8001', 'AG8002', 'AG8003', 'AB1010', 'AB1011'];
/** 32 candle requests a minute. Angel One allows 40 a minute and 2,000 an hour. */
const GAP_MS = 1900;

export class BrokerError extends Error {}
export class BrokerDisconnectedError extends BrokerError {}

interface Session {
  token: string;
  day: string;
}
interface Reply {
  status?: boolean;
  message?: string;
  errorcode?: string;
  data?: unknown;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Injectable()
export class AngelClient {
  private nextStart = 0;
  /** How often Angel One said "too many requests" since the app started. */
  refusals = 0;
  /** Replaced in tests. */
  wait: (ms: number) => Promise<unknown> = sleep;

  get isConfigured(): boolean {
    return Boolean(process.env.ANGEL_API_KEY && process.env.ANGEL_CLIENT_CODE);
  }

  /** Angel One ends every session at midnight in India. */
  get isConnected(): boolean {
    return this.session !== null;
  }

  private get session(): Session | null {
    const saved = readJson<Session | null>(SESSION_FILE, null);
    return saved?.day === istNow().day ? saved : null;
  }

  /** The PIN and code are used once and never stored. A failed login is not retried, so it cannot lock the account. */
  async login(pin: string, totp: string): Promise<void> {
    if (!this.isConfigured)
      throw new BrokerError(
        'Add ANGEL_API_KEY and ANGEL_CLIENT_CODE to the .env file first',
      );
    const reply = await this.post(
      PATHS.login,
      { clientcode: process.env.ANGEL_CLIENT_CODE, password: pin, totp },
      null,
    );
    const token = (reply.data as { jwtToken?: string } | null)?.jwtToken;
    if (!token) throw new BrokerError('Angel One did not return a session');
    writeJson(SESSION_FILE, { token, day: istNow().day });
  }

  async logout(): Promise<void> {
    const session = this.session;
    writeJson(SESSION_FILE, null);
    if (session)
      await this.post(
        PATHS.logout,
        { clientcode: process.env.ANGEL_CLIENT_CODE },
        session.token,
      );
  }

  /** Final daily candles, oldest first. Angel One returns history already adjusted for past splits and bonuses. */
  async dailyCandles(token: string, from: string, to: string): Promise<Row[]> {
    const rows: Row[] = [];
    // One request may cover 2,000 days.
    for (let start = from; start <= to; start = addDays(start, 2000)) {
      const end = addDays(start, 1999);
      const reply = await this.candleRequest({
        exchange: 'NSE',
        symboltoken: token,
        interval: 'ONE_DAY',
        // Angel One timestamps daily candles at 00:00 IST; starting at 09:00 drops the start day itself.
        fromdate: `${start} 00:00`,
        todate: `${end < to ? end : to} 23:59`,
      });
      for (const [time, open, high, low, close, volume] of (reply.data ??
        []) as [string, ...number[]][])
        rows.push([time.slice(0, 10), open, high, low, close, volume]);
    }
    return rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  }

  /**
   * 5-minute candles, oldest first, as sent: also auctions, and the candle that is still running. At most 100 days.
   * Not known: whether old ones are adjusted for splits, as the daily ones are.
   */
  async intradayCandles(
    token: string,
    from: string,
    to: string,
  ): Promise<IntradayRow[]> {
    const reply = await this.candleRequest({
      exchange: 'NSE',
      symboltoken: token,
      interval: 'FIVE_MINUTE',
      fromdate: `${from} 09:15`,
      todate: `${to} 15:30`,
    });
    return ((reply.data ?? []) as [string, ...number[]][])
      .map(
        ([time, open, high, low, close, volume]): IntradayRow => [
          Date.parse(time) / 1000,
          open,
          high,
          low,
          close,
          volume,
        ],
      )
      .sort((a, b) => a[0] - b[0]);
  }

  private async candleRequest(body: object): Promise<Reply> {
    for (let attempt = 0; ; attempt++) {
      const session = this.session;
      if (!session)
        throw new BrokerDisconnectedError('Connect Angel One first');
      const now = Date.now();
      const start = Math.max(now, this.nextStart);
      this.nextStart = start + GAP_MS;
      if (start > now) await this.wait(start - now);
      try {
        return await this.post(PATHS.candles, body, session.token);
      } catch (error) {
        if (error instanceof BrokerDisconnectedError)
          writeJson(SESSION_FILE, null);
        if (!(error instanceof RetryableError) || attempt === 3) throw error;
        await this.wait(error.isRateLimit ? 60_000 : 1000 * 2 ** attempt);
      }
    }
  }

  private async post(
    path: string,
    body: object,
    token: string | null,
  ): Promise<Reply> {
    if (!ALLOWED.includes(path))
      throw new Error(`Blocked: ${path} is not an allowed Angel One path`);
    const network = Object.values(networkInterfaces())
      .flat()
      .find((n) => n && !n.internal && n.family === 'IPv4');
    let response: Response;
    try {
      response = await fetch(HOST + path, {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          'X-ClientLocalIP': network?.address ?? '127.0.0.1',
          'X-ClientPublicIP': process.env.ANGEL_PUBLIC_IP || '127.0.0.1',
          'X-MACAddress': network?.mac ?? '00:00:00:00:00:00',
          'X-PrivateKey': process.env.ANGEL_API_KEY ?? '',
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new RetryableError('Angel One did not answer', false);
    }
    if (response.status === 403) {
      this.refusals++;
      throw new RetryableError(
        'Angel One refused the request: too many requests',
        true,
      );
    }
    if (response.status >= 500)
      throw new RetryableError(
        `Angel One had a problem (HTTP ${response.status})`,
        false,
      );
    const reply = (await response.json().catch(() => ({}))) as Reply;
    // Angel One often reports errors with HTTP 200.
    if (
      SESSION_ENDED.includes(reply.errorcode ?? '') ||
      (token && response.status === 401)
    )
      throw new BrokerDisconnectedError(
        'The Angel One session has ended. Connect again.',
      );
    if (!response.ok || reply.status !== true)
      throw new BrokerError(
        reply.message || `Angel One error (HTTP ${response.status})`,
      );
    return reply;
  }
}

class RetryableError extends BrokerError {
  constructor(
    message: string,
    readonly isRateLimit: boolean,
  ) {
    super(message);
  }
}
