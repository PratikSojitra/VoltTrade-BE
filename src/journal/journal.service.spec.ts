import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BotStore } from '../bot/bot.store';
import { Action, adjustedBars, factorAfter, Row } from '../market/adjustment';
import type { CandleStore } from '../market/candle.store';
import type { TrainingStore } from '../training/training.store';
import { JournalService } from './journal.service';

/** Noon in India on this day. */
const noon = (day: string) => new Date(`${day}T06:30:00Z`);

function setup() {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'volttrade-'));
  const rows: Row[] = [['2026-12-28', 100, 101, 99, 100, 10]];
  const actions: Action[] = [];
  const bars = () => adjustedBars(rows, actions);
  const candles = {
    bars,
    lastDay: (s: string) => (s === 'TCS' ? rows.at(-1)![0] : null),
    closeAtOrBefore: (_: string, day: string) =>
      bars().close[bars().day.findLastIndex((d) => d <= day)],
    factorAfter: (_: string, day: string) => factorAfter(actions, day),
  } as unknown as CandleStore;
  const training = {
    cases: new Map([['c1', { symbol: 'INFY' }]]),
  } as unknown as TrainingStore;
  const bots = { accounts: [] } as unknown as BotStore;
  const journal = new JournalService(candles, training, bots);
  const trade = journal.add(
    { symbol: 'TCS', qty: 10, entry: 100, stop: 95, target: 110 },
    noon('2026-12-29'),
  );
  const next = (...bar: Row) => {
    rows.push(bar);
    journal.settle();
    return journal.view(trade);
  };
  return { journal, trade, next, actions, candles, training, bots };
}

describe('the journal', () => {
  it('keeps news with the time it was added, only while the trade is open', () => {
    const { journal, trade } = setup();
    journal.addNews(trade.id, { text: 'Good results' }, noon('2026-12-29'));
    const link = 'https://example.com/a';
    journal.addNews(trade.id, { text: 'Order won', link }, noon('2026-12-30'));
    expect(journal.view(trade).news).toEqual([
      { at: '2026-12-29T06:30:00.000Z', text: 'Good results', link: null },
      { at: '2026-12-30T06:30:00.000Z', text: 'Order won', link },
    ]);
    journal.update(trade.id, { exitPrice: 101 }, noon('2026-12-30'));
    // Written afterwards, it would only explain what already happened.
    expect(() => journal.addNews(trade.id, { text: 'Late' })).toThrow('closed');
    expect(() => journal.addNews(99, { text: 'x' })).toThrow('does not exist');
    expect(journal.view(trade).news).toHaveLength(2);
  });

  it('keeps at most 50 news notes for a trade', () => {
    const { journal, trade } = setup();
    for (let i = 0; i < 50; i++) journal.addNews(trade.id, { text: 'x' });
    expect(() => journal.addNews(trade.id, { text: 'x' })).toThrow('50');
  });

  it('ignores the entry day, then closes at the target', () => {
    const { next } = setup();
    // This low came before the entry at noon, for all we know.
    expect(next('2026-12-29', 97, 101, 90, 100, 10)).toMatchObject({
      exitDay: null,
    });
    const v = next('2026-12-30', 101, 111, 100, 110, 10);
    expect(v).toMatchObject({
      exitDay: '2026-12-30',
      exit: 110,
      reason: 'TARGET',
    });
    expect(v.pnl).toBeCloseTo(100 - 2.5);
    expect(v.r).toBeCloseTo((10 - 0.25) / 5);
  });

  it('takes the open when the price jumps past the stop', () => {
    const { next } = setup();
    expect(next('2026-12-30', 90, 92, 88, 91, 10)).toMatchObject({
      exit: 90,
      reason: 'STOP',
    });
  });

  it('is not fooled by a split', () => {
    const { next, actions, journal } = setup();
    actions.push({ exDate: '2026-12-30', factor: 2 });
    const v = next('2026-12-30', 51, 52, 50, 51, 20);
    expect(v).toMatchObject({
      exitDay: null,
      qty: 20,
      entry: 50,
      stop: 47.5,
      target: 55,
      last: 51,
    });
    expect(v.pnl).toBeCloseTo(20);
    expect(journal.overview().stats.trades).toBe(0);
  });

  it('measures R against the first stop and remembers moved stops', () => {
    const { journal, trade, next } = setup();
    journal.update(trade.id, { stop: 90 }, noon('2026-12-30'));
    // 93 is past the old stop, but maybe only after it was moved.
    expect(next('2026-12-30', 100, 101, 93, 95, 10)).toMatchObject({
      exitDay: null,
      planChanges: 1,
    });
    const v = next('2026-12-31', 95, 96, 90, 91, 10);
    expect(v).toMatchObject({ exit: 90, reason: 'STOP' });
    expect(v.r).toBeCloseTo((-10 - 0.25) / 5);
  });

  it('uses the old stop for days before the change, even if prices arrive late', () => {
    const { journal, trade, next } = setup();
    journal.update(trade.id, { stop: 90 }, noon('2027-01-04'));
    expect(next('2026-12-31', 100, 101, 94, 96, 10)).toMatchObject({
      exitDay: '2026-12-31',
      exit: 95,
    });
  });

  it('closes by hand once, and keeps notes editable', () => {
    const { journal, trade } = setup();
    journal.update(trade.id, { exitPrice: 104 }, noon('2026-12-30'));
    expect(journal.view(trade)).toMatchObject({
      exit: 104,
      reason: 'MANUAL',
      exitDay: '2026-12-30',
    });
    expect(() => journal.update(trade.id, { exitPrice: 105 })).toThrow(
      'already closed',
    );
    expect(() => journal.remove(trade.id)).toThrow('cannot be deleted');
    expect(journal.update(trade.id, { notes: 'Left early' }).notes).toBe(
      'Left early',
    );
  });

  it('puts the plan first when late prices show it was hit before the trade was closed by hand', () => {
    const { journal, trade, next } = setup();
    journal.update(trade.id, { exitPrice: 104 }, noon('2027-01-01'));
    expect(next('2026-12-30', 100, 101, 99, 100, 10)).toMatchObject({
      reason: 'MANUAL',
      exit: 104,
    });
    expect(next('2026-12-31', 97, 98, 94, 96, 10)).toMatchObject({
      reason: 'STOP',
      exit: 95,
      exitDay: '2026-12-31',
    });
    expect(trade.closedByHand).toEqual({ day: '2027-01-01', price: 104 });
  });

  it('keeps a manual exit when the plan was hit only on that day or later', () => {
    const { journal, trade, next } = setup();
    journal.update(trade.id, { exitPrice: 104 }, noon('2026-12-31'));
    next('2026-12-30', 100, 101, 99, 100, 10);
    next('2026-12-31', 97, 98, 90, 96, 10);
    expect(next('2027-01-01', 90, 91, 88, 90, 10)).toMatchObject({
      reason: 'MANUAL',
      exit: 104,
    });
  });

  it('rejects plans that make no sense', () => {
    const { journal } = setup();
    const add = (changes: object) => () =>
      journal.add({
        symbol: 'TCS',
        qty: 1,
        entry: 100,
        stop: 95,
        target: 110,
        ...changes,
      });
    expect(add({ stop: 100 })).toThrow('below the entry');
    expect(add({ target: 99 })).toThrow('above the entry');
    expect(add({ entry: 1000, target: 1100 })).toThrow('20% away');
    expect(add({ caseId: 'c1' })).toThrow('another stock');
    expect(add({ symbol: 'NOPE' })).toThrow('no prices');
  });

  it('survives a restart', () => {
    const { journal, candles, training, bots } = setup();
    expect(new JournalService(candles, training, bots).trades).toEqual(
      journal.trades,
    );
  });
});
