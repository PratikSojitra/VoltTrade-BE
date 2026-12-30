import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ProvidersService } from '../ai/providers.service';
import type { BotStore } from '../bot/bot.store';
import type { JournalService } from '../journal/journal.service';
import type { CandleStore } from '../market/candle.store';
import type { TrainingStore } from '../training/training.store';
import { ReviewService } from './review.service';

const trade = (i: number) => ({
  symbol: 'RELIANCE',
  caseId: 'STRICT:RELIANCE:BULL_FLAG:2026-01-01',
  pattern: 'BULL_FLAG',
  entryDay: '2026-01-01',
  exitDay: `2026-01-${10 + i}`,
  entry: 1234.5,
  stop: 1100,
  firstStop: 1200,
  target: 1400,
  exit: 1300,
  planChanges: 1,
  reason: 'MANUAL',
  r: 0.5,
  notes: 'Felt nervous about Reliance at 1234.5 on 2026-01-01',
  news: [{ at: '2026-01-02T05:00:00Z', text: 'Jio list price', link: null }],
});
const answer = {
  summary: 'Fine',
  findings: Array.from({ length: 9 }, () => ({
    finding: 'x'.repeat(999),
    evidence: 'y',
  })),
  suggestions: ['a', 'b', 'c', 'd'],
};

function setup(
  count: number,
  reply: object = { ok: true, value: answer, tokensIn: 10, tokensOut: 5 },
) {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'volttrade-'));
  const ask = jest.fn().mockResolvedValue(reply);
  const providers = {
    get: () => ({ name: 'Gemini' }),
    client: () => ({ ask }),
  } as unknown as ProvidersService;
  const trades = Array.from({ length: count }, (_, i) => trade(i));
  const journal = {
    overview: () => ({ trades: [...trades, { ...trade(0), exitDay: null }] }),
  } as unknown as JournalService;
  const bots = {
    find: (id: number) => (id === 7 ? { trades } : undefined),
  } as unknown as BotStore;
  const training = {
    cases: new Map(),
    decision: () => ({ reason: 'Strong volume' }),
  } as unknown as TrainingStore;
  const candles = {
    stocks: [{ symbol: 'RELIANCE', name: 'Reliance Industries Ltd.' }],
  } as unknown as CandleStore;
  return {
    ask,
    service: new ReviewService(providers, journal, bots, training, candles),
  };
}

describe('AI reviews', () => {
  it.each([
    ['the journal', null],
    ['a bot', 7],
  ])('send no stock name, date, or price for %s', async (_, id) => {
    const { ask, service } = setup(6);
    await service.create(1, 'm', id);
    const sent = JSON.stringify((ask.mock.calls[0] as unknown[])[2]);
    expect(sent).not.toMatch(/RELIANCE|20\d\d-\d\d|1234|1200|1400|Jio/i);
    // The text of news could give the stock away, so only its number is sent.
    if (id === null) expect(sent).toContain('"newsNotes":1');
    expect(sent).toContain(id === null ? 'Felt nervous' : 'Strong volume');
    if (id === null) expect(sent).toContain('further away');
  });
  it('are saved, shortened, and kept apart', async () => {
    const { service } = setup(6);
    const review = await service.create(1, 'm', null);
    expect(review.findings).toHaveLength(5);
    expect(review.findings[0].finding).toHaveLength(600);
    expect(review.suggestions).toHaveLength(3);
    expect(service.list(null)).toEqual([review]);
    expect(service.list(7)).toEqual([]);
  });
  it('are not asked for with too few trades', async () => {
    const { ask, service } = setup(4);
    await expect(service.create(1, 'm', null)).rejects.toThrow('at least 5');
    expect(ask).not.toHaveBeenCalled();
  });
  it('pass on what went wrong', async () => {
    const { service } = setup(6, {
      ok: false,
      kind: 'UNAVAILABLE',
      message: 'Rate limit',
    });
    await expect(service.create(1, 'm', null)).rejects.toThrow('Rate limit');
    expect(service.list(null)).toEqual([]);
  });
});
