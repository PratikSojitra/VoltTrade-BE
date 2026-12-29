import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { samplePriceFile } from '../engine/testing/fixture';
import type { Row } from '../market/adjustment';
import { CandleStore } from '../market/candle.store';
import { CaseService } from './case.service';
import { TrainingStore } from './training.store';

jest.setTimeout(60_000);
const file = samplePriceFile();
const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Row[]>;
const CUT = '2026-10-30';

function setup(prices: string) {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'volttrade-'));
  process.env.START_CANDLES = prices;
  const candles = new CandleStore();
  candles.onModuleInit();
  const training = new TrainingStore();
  training.onModuleInit();
  return { candles, training, cases: new CaseService(candles, training) };
}

it('saves the same patterns after a download that stopped half way as after a whole one', async () => {
  const whole = setup(file);
  await whole.cases.refresh();

  const start = join(mkdtempSync(join(tmpdir(), 'volttrade-')), 'start.json');
  const before = Object.entries(all).map(([symbol, rows]) => [
    symbol,
    rows.filter((r) => r[0] <= CUT),
  ]);
  writeFileSync(start, JSON.stringify(Object.fromEntries(before)));
  const { candles, training, cases } = setup(start);
  await cases.refresh();

  // Only 10 of the 50 stocks get their new days.
  const symbols = candles.symbols();
  // The broker does not adjust prices, and one stock had a split in these days.
  const asTraded = (s: string, [day, o, h, l, c, v]: Row): Row => {
    const f = candles.factorAfter(s, day);
    return [day, o * f, h * f, l * f, c * f, v / f];
  };
  const add = (list: string[]) =>
    list.forEach((s) =>
      candles.add(
        s,
        all[s].filter((r) => r[0] > CUT).map((r) => asTraded(s, r)),
      ),
    );
  add(symbols.slice(0, 10));
  candles.save(new Set(symbols.slice(10)));
  await cases.refresh();
  expect(candles.completeThrough).toBe(CUT);
  const days = [...training.cases.values()].map((c) => c.day).sort();
  expect(days.at(-1)! <= CUT).toBe(true);

  add(symbols.slice(10));
  candles.save();
  await cases.refresh();
  const sorted = (store: TrainingStore) =>
    [...store.cases.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  expect(training.cases.size).toBeGreaterThan(500);
  expect(sorted(training)).toEqual(sorted(whole.training));
});
