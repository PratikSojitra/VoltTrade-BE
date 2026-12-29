import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BotRunner } from '../bot/bot.runner';
import {
  AngelClient,
  BrokerDisconnectedError,
  BrokerError,
} from '../broker/angel.client';
import { priceFile } from '../engine/testing/fixture';
import type { JournalService } from '../journal/journal.service';
import type { BackupService } from '../storage/backup.service';
import type { CaseService } from '../training/case.service';
import type { Row } from './adjustment';
import { CandleStore } from './candle.store';
import { SyncService } from './sync.service';

const LAST = '2026-12-24';
const [MON, TUE] = ['2026-12-28', '2026-12-29'];
const prices = priceFile();

/** A broker that repeats each stock's last close, unless a test says otherwise. */
function setup(
  change: (symbol: string, rows: Row[], from: string) => Row[] = (_, r) => r,
) {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'volttrade-'));
  process.env.START_CANDLES = prices;
  const candles = new CandleStore();
  candles.onModuleInit();
  const angel = {
    isConnected: true,
    calls: 0,
    dailyCandles: (token: string, from: string) => {
      angel.calls++;
      const { symbol } = candles.stocks.find((s) => s.token === token)!;
      const close = candles.lastRow(symbol)![4];
      const rows = [MON, TUE]
        .filter((d) => d >= from)
        .map((d): Row => [d, close, close, close, close, 1]);
      return Promise.resolve(change(symbol, rows, from));
    },
  };
  let refreshed = 0;
  const cases = {
    refresh: () => Promise.resolve(void refreshed++),
  } as unknown as CaseService;
  const sync = new SyncService(
    angel as unknown as AngelClient,
    candles,
    cases,
    { runAll: () => Promise.resolve() } as unknown as BotRunner,
    { settle: () => undefined } as unknown as JournalService,
    { run: () => Promise.resolve() } as unknown as BackupService,
  );
  return { candles, angel, sync, cases, refreshed: () => refreshed };
}

describe('the daily update', () => {
  // Only the date is fake: both new days are over.
  beforeAll(() =>
    jest.useFakeTimers({
      now: new Date('2026-12-31T00:00:00Z'),
      doNotFake: [
        'setTimeout',
        'setImmediate',
        'setInterval',
        'nextTick',
        'queueMicrotask',
        'performance',
        'hrtime',
        'clearTimeout',
        'clearImmediate',
        'clearInterval',
      ],
    }),
  );
  afterAll(() => jest.useRealTimers());

  it('moves on when every stock has the new days', async () => {
    const { candles, sync } = setup();
    expect(candles.completeThrough).toBe(LAST);
    await sync.start();
    expect(candles.completeThrough).toBe(TUE);
    expect(sync.problem).toBeNull();
  });

  it('waits for a stock whose price is late', async () => {
    let isLate = true;
    const { candles, sync } = setup((symbol, rows) =>
      symbol === 'TCS' && isLate ? rows.filter((r) => r[0] < TUE) : rows,
    );
    await sync.start();
    expect(candles.completeThrough).toBe(MON);
    isLate = false;
    await sync.start();
    expect(candles.completeThrough).toBe(TUE);
  });

  it('does not wait forever for a suspended stock', async () => {
    const days = ['26', '27', '28', '29', '30'].map((d) => `2026-12-${d}`);
    const { candles, sync } = setup((symbol, rows) => {
      if (symbol === 'TCS') return [];
      return days.map((d): Row => [d, ...rows[0].slice(1)] as Row);
    });
    await sync.start();
    expect(candles.completeThrough).toBe('2026-12-30');
  });

  it('holds back a split that is not on the list', async () => {
    const { candles, sync } = setup((symbol, rows) =>
      symbol === 'TCS'
        ? rows.map(
            (r): Row =>
              r[0] === TUE
                ? [TUE, r[1] / 2, r[2] / 2, r[3] / 2, r[4] / 2, 1]
                : r,
          )
        : rows,
    );
    await sync.start();
    expect(candles.lastDay('TCS')).toBe(MON);
    expect(candles.completeThrough).toBe(MON);
    expect(sync.warnings[0]).toContain('TCS opened 50% lower on 2026-12-29');
    jest.spyOn(candles, 'hasActionOn').mockReturnValue(true);
    await sync.start();
    expect(candles.completeThrough).toBe(TUE);
    expect(sync.warnings).toEqual([]);
  });

  it('stops after three failures in a row, and does not move on', async () => {
    const { candles, angel, sync } = setup(() => {
      throw new BrokerError('Down');
    });
    await sync.start();
    expect(angel.calls).toBe(3);
    expect(candles.completeThrough).toBe(LAST);
    expect(sync.problem).toContain('50 stock(s)');
  });

  it('does not move on when the session ends half way', async () => {
    let left = 10;
    const { candles, sync } = setup((_, rows) => {
      if (left-- > 0) return rows;
      throw new BrokerDisconnectedError('Ended');
    });
    await sync.start();
    expect(candles.completeThrough).toBe(LAST);
    expect(sync.problem).toContain('40 stock(s)');
  });

  it('drops the message of a failed update after one that worked', async () => {
    const { angel, sync, cases } = setup();
    angel.isConnected = false;
    jest.spyOn(cases, 'refresh').mockRejectedValueOnce(new Error('Test'));
    await sync.start();
    expect(sync.problem).toContain('stopped with an error');
    await sync.start();
    expect(sync.problem).toBeNull();
  });

  it('downloads when the broker was connected during an update', async () => {
    const { candles, angel, sync, refreshed } = setup();
    angel.isConnected = false;
    const first = sync.start();
    angel.isConnected = true;
    await Promise.all([first, sync.start()]);
    expect(refreshed()).toBe(2);
    expect(candles.completeThrough).toBe(TUE);
  });
});
