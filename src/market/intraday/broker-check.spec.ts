import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  AngelClient,
  BrokerDisconnectedError,
  BrokerError,
} from '../../broker/angel.client';
import type { Row } from '../adjustment';
import type { CandleStore } from '../candle.store';
import { addDays } from '../ist';
import { BrokerCheck, CheckId } from './broker-check';
import { IntradayRow, toTime } from './session';

const HOLIDAY = '2026-12-25';
const range = (from: string, to: string) => {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
};
const isTrading = (d: string) =>
  ![0, 6].includes(new Date(d).getUTCDay()) && d !== HOLIDAY;
const hasAuction = (d: string) => d >= '2026-08-03' && d <= '2026-12-06';

/** One day as Angel One should send it: also the auction, and fillers without trades. */
const goodDay = (day: string): IntradayRow[] =>
  Array.from({ length: 75 }, (_, i) => {
    const isAuctionTime = hasAuction(day) && i >= 72;
    const volume = isAuctionTime ? (i === 74 ? 90 : 0) : 10;
    return [toTime(day, '09:15') + i * 300, 100, 101, 99, 100, volume];
  });

interface Faults {
  day?: (day: string) => IntradayRow[];
  maxRows?: number;
  holiday?: IntradayRow[];
  daily?: (row: Row) => Row;
  refuseAt?: number;
  fail?: Error;
  /** Prices before the split as traded, not adjusted. */
  isTraded?: { daily?: boolean; intraday?: boolean };
  volumeBeforeSplit?: number;
}
const SPLIT = { symbol: 'S7', token: '7', exDate: '2026-11-30', factor: 2 };
function setup(faults: Faults = {}) {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'volttrade-'));
  const days = range('2026-01-01', '2026-12-28').filter(isTrading);
  const bars = {
    day: days,
    open: days.map(() => 100),
    high: days.map(() => 101),
    low: days.map(() => 99),
    close: days.map(() => 100),
    volume: days.map(() => 800),
  };
  const candles = {
    stocks: Array.from({ length: 50 }, (_, i) => ({
      symbol: i ? `S${i}` : 'RELIANCE',
      token: `${i}`,
    })),
    bars: () => bars,
    factorAfter: () => 1,
    latestSplit: () => SPLIT,
  } as unknown as CandleStore;
  let calls = 0;
  const angel = {
    isConnected: true,
    refusals: 0,
    intradayCandles: (token: string, from: string, to: string) => {
      if (faults.fail) return Promise.reject(faults.fail);
      if (++calls === faults.refuseAt) angel.refusals++;
      if (from === HOLIDAY && to === HOLIDAY)
        return Promise.resolve(faults.holiday ?? []);
      const rows = range(from, to)
        .filter(isTrading)
        .flatMap(faults.day ?? goodDay)
        .map(([t, o, h, l, c, v]): IntradayRow => {
          const isBefore =
            token === SPLIT.token && t < toTime(SPLIT.exDate, '00:00');
          const k = isBefore && faults.isTraded?.intraday ? SPLIT.factor : 1;
          return [t, o * k, h * k, l * k, c * k, v];
        });
      return Promise.resolve(rows.slice(0, faults.maxRows));
    },
    dailyCandles: (token: string, from: string, to: string) =>
      Promise.resolve(
        range(from, to)
          .filter(isTrading)
          .map((d): Row => {
            const isBefore = token === SPLIT.token && d < SPLIT.exDate;
            const k = isBefore && faults.isTraded?.daily ? SPLIT.factor : 1;
            const volume = (isBefore && faults.volumeBeforeSplit) || 800;
            return [d, 100 * k, 101 * k, 99 * k, 100 * k, volume];
          })
          .map(faults.daily ?? ((r) => r)),
      ),
  };
  const check = new BrokerCheck(angel as unknown as AngelClient, candles);
  const run = async () => {
    await check.start();
    const { result } = check.state();
    return Object.fromEntries(
      result!.checks.map((c) => [c.id, c]),
    ) as unknown as Record<CheckId, { status: string; detail: string }>;
  };
  return { check, run, calls: () => calls };
}

describe('the check of Angel One', () => {
  it('is content when everything is as expected', async () => {
    const { run, check, calls } = setup();
    const found = await run();
    expect(Object.keys(found)).toEqual([
      'DAILY',
      'ROWS',
      'HOURS',
      'AUCTION',
      'MATCH',
      'SPLIT',
      'HOLIDAY',
      'SPEED',
    ]);
    for (const { status, detail } of Object.values(found))
      expect({ status, detail }).toMatchObject({ status: 'OK' });
    expect(calls()).toBeGreaterThan(35);
    expect(check.state()).toMatchObject({ progress: null });
    // Still there after a restart.
    const again = new BrokerCheck({} as AngelClient, {} as CandleStore);
    expect(again.state().result).toEqual(check.state().result);
  });

  it('notices daily prices that differ from the stored ones', async () => {
    const { run } = setup({
      daily: ([day, o, h, l, c, v]) => [
        day,
        o,
        h,
        l,
        day === '2026-12-22' ? c + 0.4 : c,
        v,
      ],
    });
    const { DAILY } = await run();
    expect(DAILY.status).toBe('WRONG');
    expect(DAILY.detail).toMatch(/2026-12-22.*close.*100\.40.*100\.00/);
  });

  it('notices an answer that was cut off', async () => {
    const { ROWS } = await setup({ maxRows: 500 }).run();
    expect(ROWS.status).toBe('LOOK');
    expect(ROWS.detail).toMatch(/500 candles/);
  });

  it('notices other trading hours', async () => {
    const { HOURS } = await setup({
      day: (d) => goodDay(d).slice(1),
    }).run();
    expect(HOURS.status).toBe('WRONG');
    expect(HOURS.detail).toContain('09:20');
  });

  it('notices ordinary trading after 15:15 in the months with the auction', async () => {
    const { AUCTION } = await setup({
      day: (d) =>
        goodDay(d).map(([t, o, h, l, c]): IntradayRow => [t, o, h, l, c, 10]),
    }).run();
    expect(AUCTION.status).toBe('WRONG');
  });

  it('notices candles that do not fit the daily ones', async () => {
    const { MATCH } = await setup({
      day: (d) =>
        goodDay(d).map(
          ([t, o, , l, c, v]): IntradayRow => [t, o, 100.5, l, c, v],
        ),
    }).run();
    expect(MATCH.status).toBe('WRONG');
  });

  it('says how 5-minute prices before a split come. The app copes with both', async () => {
    const adjusted = (await setup().run()).SPLIT;
    expect(adjusted.status).toBe('OK');
    expect(adjusted.detail).toMatch(/S7.*2026-11-30.*already adjusted/);
    const traded = (await setup({ isTraded: { intraday: true } }).run()).SPLIT;
    expect(traded.status).toBe('OK');
    expect(traded.detail).toContain('as traded');
  });

  it('notices daily prices or volumes that are not adjusted, because the daily update relies on it', async () => {
    const prices = (await setup({ isTraded: { daily: true } }).run()).SPLIT;
    expect(prices.status).toBe('WRONG');
    expect(prices.detail).toContain('daily prices');
    const volumes = (await setup({ volumeBeforeSplit: 400 }).run()).SPLIT;
    expect(volumes.status).toBe('WRONG');
    expect(volumes.detail).toContain('daily volumes');
  });

  it('notices candles on a holiday', async () => {
    const { HOLIDAY: found } = await setup({
      holiday: goodDay(HOLIDAY),
    }).run();
    expect(found.status).toBe('WRONG');
  });

  it('notices a refused request, and stops asking', async () => {
    const { run, calls } = setup({ refuseAt: 10 });
    const { SPEED } = await run();
    expect(SPEED.status).toBe('LOOK');
    expect(calls()).toBe(10);
  });

  it('reports an error and goes on with the other checks', async () => {
    const found = await setup({ fail: new BrokerError('Invalid token') }).run();
    expect(found.DAILY.status).toBe('OK');
    expect(found.ROWS).toMatchObject({ status: 'WRONG' });
    expect(found.ROWS.detail).toContain('Invalid token');
    // It has nothing to compare, and must not look like a success.
    expect(found.HOURS.status).toBe('WRONG');
    expect(found.MATCH.status).toBe('SKIPPED');
  });

  it('ends when the session ends', async () => {
    const found = await setup({
      fail: new BrokerDisconnectedError('The session has ended'),
    }).run();
    expect(found.ROWS.detail).toContain('The session has ended');
    expect(found.SPEED.status).toBe('SKIPPED');
  });

  it('runs only once at a time', async () => {
    const { check, calls } = setup();
    await Promise.all([check.start(), check.start()]);
    const once = calls();
    await check.start();
    expect(calls()).toBe(2 * once);
  });
});
