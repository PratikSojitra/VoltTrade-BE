import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { AngelClient } from '../../broker/angel.client';
import type { CandleStore } from '../candle.store';
import { addDays } from '../ist';
import { IntradayService } from './intraday.service';
import { MarketDb } from './market.db';
import { IntradayRow, toTime } from './session';

const isWeekday = (day: string) => ![0, 6].includes(new Date(day).getUTCDay());
const range = (from: string, to: string) => {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
};
const HOLIDAY = '2026-12-25';
const at = (day: string, time: string) => new Date(toTime(day, time) * 1000);

/** A stand-in for Angel One. It can cut its answers off, as some developers report. */
function setup({
  maxRows = Infinity,
  firstDay = '2017-01-02',
  /** What the broker multiplies the prices of a day with. */
  sends = () => 1,
  lastDaily = '2026-12-28',
} = {}) {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'volttrade-'));
  const daily = range('2026-01-01', lastDaily).filter(
    (d) => isWeekday(d) && d !== HOLIDAY,
  );
  let action = { exDate: '', factor: 1 };
  const candles = {
    stocks: [{ symbol: 'TCS', token: '11536' }],
    bars: () => ({
      day: daily,
      high: daily.map(() => 101),
      low: daily.map(() => 99),
    }),
    factorAfter: (_: string, day: string) =>
      day < action.exDate ? action.factor : 1,
  } as unknown as CandleStore;
  const asked: [string, string][] = [];
  const angel = {
    isConnected: true,
    intradayCandles: jest.fn((_token: string, from: string, to: string) => {
      asked.push([from, to]);
      const rows = range(from, to)
        .filter((d) => isWeekday(d) && d !== HOLIDAY && d >= firstDay)
        .flatMap((day) =>
          Array.from({ length: 75 }, (_, i): IntradayRow => {
            const t = toTime(day, '09:15') + i * 300;
            const k = sends(day);
            return [t, 100.05 * k, 101 * k, 99 * k, 100 * k, 10 / k];
          }),
        );
      return Promise.resolve(rows.slice(0, maxRows));
    }),
  };
  const db = new MarketDb();
  const service = new IntradayService(
    db,
    angel as unknown as AngelClient,
    candles,
  );
  const evening = at('2026-12-28', '20:00');
  return {
    db,
    angel,
    asked,
    service,
    evening,
    split: (factor: number, exDate = '2027-01-04') =>
      (action = { exDate, factor }),
  };
}

describe('intraday candles', () => {
  it('loads the newest 100 days first, then older ones, and asks for nothing twice', async () => {
    const { service, asked, evening, db } = setup();
    await service.load('TCS', evening);
    expect(asked).toEqual([['2026-09-20', '2026-12-28']]);
    await service.load('TCS', evening);
    // The 20th was a Sunday, and the 19th a Saturday.
    expect(asked[1]).toEqual(['2026-06-11', '2026-09-18']);
    const view = service.view('TCS', '5m', 5000);
    expect(view.from).toBe('2026-06-11');
    expect(view.through).toBe('2026-12-28');
    db.close();
  });

  it('stops asking when everything is there', async () => {
    const { service, asked, evening, db } = setup({ firstDay: '2026-10-01' });
    for (let i = 0; i < 8; i++) await service.load('TCS', evening);
    // Before October the broker has nothing. That is remembered too.
    expect(asked).toHaveLength(4);
    expect(service.view('TCS', '5m', 10).from).toBe('2026-10-01');
    db.close();
  });

  it('notices an answer that was cut off, and asks for less from then on', async () => {
    const { service, asked, evening, db } = setup({ maxRows: 500 });
    await service.load('TCS', evening);
    // 500 rows are 6 days and a part of the 7th. Asked again, for the newest days.
    expect(asked).toHaveLength(2);
    const [from, to] = asked[1];
    expect(to).toBe('2026-12-28');
    expect(from > '2026-12-15').toBe(true);
    expect(service.view('TCS', '5m', 5000).through).toBe('2026-12-28');
    // No day is kept with only a part of its candles.
    for (let i = 0; i < 6; i++) await service.load('TCS', evening);
    const perDay = new Map<string, number>();
    for (const { time } of service.view('TCS', '5m', 5000).candles) {
      const day = new Date(time * 1000).toISOString().slice(0, 10);
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
    const loaded = db.loadedDays('TCS');
    expect(loaded.size).toBeGreaterThan(20);
    // Until 6 December the closing auction began at 15:15: three candles fewer.
    for (const day of loaded)
      expect(perDay.get(day)).toBe(day > '2026-12-06' ? 75 : 72);
    db.close();
  });

  it('shows today, but asks for it again until the evening', async () => {
    const { service, asked, db } = setup();
    await service.load('TCS', at('2026-12-28', '11:02'));
    const { candles, through } = service.view('TCS', '5m', 1);
    expect(candles[0].time).toBe(toTime('2026-12-28', '10:55'));
    expect(through).toBe('2026-12-28');
    await service.load('TCS', at('2026-12-28', '11:03'));
    // Not every minute: until the next candle it loads older days.
    expect(asked[1][1] < '2026-12-28').toBe(true);
    await service.load('TCS', at('2026-12-28', '18:30'));
    expect(asked[2][1]).toBe('2026-12-28');
    expect(service.view('TCS', '5m', 1).candles[0].time).toBe(
      toTime('2026-12-28', '15:25'),
    );
    db.close();
  });

  it('keeps nothing of a failed request', async () => {
    const { service, angel, evening, db } = setup();
    angel.intradayCandles.mockRejectedValueOnce(new Error('No answer'));
    await expect(service.load('TCS', evening)).rejects.toThrow('No answer');
    expect(db.loadedDays('TCS').size).toBe(0);
    await service.load('TCS', evening);
    expect(service.view('TCS', '5m', 1).candles).toHaveLength(1);
    db.close();
  });

  it('asks once when two pages open the same chart', async () => {
    const { service, asked, evening, db } = setup();
    await Promise.all([
      service.load('TCS', evening),
      service.load('TCS', evening),
    ]);
    expect(asked).toHaveLength(1);
    db.close();
  });

  it('makes larger candles and applies splits when reading', async () => {
    const { service, evening, split, db } = setup();
    await service.load('TCS', evening);
    const hour = service.view('TCS', '1h', 7).candles;
    expect(hour).toHaveLength(7);
    expect(hour[0]).toEqual({
      time: toTime('2026-12-28', '09:15'),
      open: 100.05,
      high: 101,
      low: 99,
      close: 100,
      volume: 120,
    });
    split(2);
    expect(service.view('TCS', '15m', 1).candles[0]).toMatchObject({
      open: 50.025,
      volume: 60,
    });
    const older = service.view('TCS', '5m', 2, hour[0].time).candles;
    expect(older.at(-1)!.time).toBe(toTime('2026-12-24', '15:25'));
    db.close();
  });

  // Whether Angel One adjusts old 5-minute candles is not known. TECHM really had this one.
  const EX_DATE = '2026-11-30';
  it.each([
    ['already adjusted', () => 1],
    ['as traded', (day: string) => (day < EX_DATE ? 2 : 1)],
  ])('shows no jump at a split when prices come %s', async (_, sends) => {
    const { service, evening, split, db } = setup({ sends });
    split(2, EX_DATE);
    await service.load('TCS', evening);
    const { candles, from } = service.view('TCS', '5m', 5000);
    expect(from! < EX_DATE).toBe(true);
    for (const { high, low, volume } of candles)
      expect({ high, low, volume }).toEqual({ high: 101, low: 99, volume: 10 });
    // What is saved is always as traded, so a later line in the list is right for all of it.
    const [saved] = db.candles('TCS', 1, toTime(EX_DATE, '09:00'));
    expect(saved.slice(2, 4)).toEqual([202, 198]);
    db.close();
  });

  it('keeps out days that do not fit the daily candle, and asks again later', async () => {
    // The broker already adjusts for a split that is not in the list yet.
    const isOld = (day: string) => day < '2026-12-22';
    const { service, asked, evening, db } = setup({
      sends: (day) => (isOld(day) ? 0.5 : 1),
    });
    await service.load('TCS', evening);
    expect(service.view('TCS', '5m', 5000).from).toBe('2026-12-22');
    expect([...db.loadedDays('TCS')].filter(isOld)).toEqual([]);
    const later = new Date(evening.getTime() + 31 * 60_000);
    await service.load('TCS', later);
    expect(asked[1][1]).toBe('2026-12-21');
    db.close();
  });

  it('is not done with a day before its daily candle is there to compare', async () => {
    const { service, evening, db } = setup({ lastDaily: '2026-12-24' });
    await service.load('TCS', evening);
    expect(service.view('TCS', '5m', 1).through).toBe('2026-12-28');
    expect(db.loadedDays('TCS').has('2026-12-24')).toBe(true);
    expect(db.loadedDays('TCS').has('2026-12-28')).toBe(false);
    db.close();
  });

  it('refuses a stock that is not in the list', async () => {
    const { service, evening, db } = setup();
    expect(() => service.view('NOPE', '5m', 1)).toThrow('Nifty 50');
    await expect(service.load('NOPE', evening)).rejects.toThrow('Nifty 50');
    db.close();
  });
});
