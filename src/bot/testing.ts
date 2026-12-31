import { cpSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { priceFile } from '../engine/testing/fixture';
import type { LlmClient } from '../ai/llm.client';
import type { ProvidersService } from '../ai/providers.service';
import { CandleStore } from '../market/candle.store';
import { CaseService } from '../training/case.service';
import { ModelService } from '../training/model.service';
import { TrainingStore } from '../training/training.store';
import { BotAccount, BotStore } from './bot.store';
import { BotRunner } from './bot.runner';
import { Brains } from './brains';
import { ChatService } from './chat.service';
import { PatternsService } from '../training/patterns.service';

/** The scan of 10 years takes seconds, so it runs once and each test gets a copy. */
let scanned: string | null = null;

const prices = priceFile();

/** The real bot, saving to a temporary folder. */
export async function testBot(client?: LlmClient) {
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'volttrade-'));
  if (scanned) cpSync(scanned, process.env.DATA_DIR, { recursive: true });
  process.env.START_CANDLES = prices;
  process.env.AI_CALL_DELAY_MS = '';
  const candles = new CandleStore();
  candles.onModuleInit();
  const training = new TrainingStore();
  training.onModuleInit();
  const cases = new CaseService(candles, training);
  if (scanned) cases.indexByDay();
  else {
    await cases.refresh();
    scanned = mkdtempSync(join(tmpdir(), 'volttrade-scan-'));
    cpSync(process.env.DATA_DIR, scanned, { recursive: true });
  }
  const bots = new BotStore();
  const providers = {
    client: () => client,
    get: () => ({}),
  } as unknown as ProvidersService;
  const chat = new ChatService(
    candles,
    cases,
    training,
    new PatternsService(candles, training),
    bots,
  );
  const models = new ModelService(training);
  const brains = new Brains(training, models, providers, chat);
  const runner = new BotRunner(candles, cases, training, bots, brains, chat);
  const account = (changes: Partial<BotAccount> = {}): BotAccount => {
    const startDay = changes.startDay ?? '2019-12-31';
    const item: BotAccount = {
      id: bots.accounts.length + 1,
      name: `Test ${bots.accounts.length + 1}`,
      brain: 'RULES',
      startCash: 1_000_000,
      riskPct: 1,
      maxOpen: 5,
      maxCalls: 300,
      callsUsed: 0,
      startDay,
      liveFrom: '2026-12-28',
      isActive: true,
      note: null,
      cash: 1_000_000,
      tradedThrough: startDay,
      decidedThrough: startDay,
      pending: [],
      outcomes: {},
      trades: [],
      values: [],
      ...changes,
    };
    bots.add(item);
    return item;
  };
  return {
    candles,
    training,
    cases,
    bots,
    brains,
    chat,
    runner,
    providers,
    account,
  };
}

export const worstFall = (
  values: [string, number][],
  start: number,
): number => {
  let peak = start;
  let fall = 0;
  for (const [, v] of values) {
    peak = Math.max(peak, v);
    fall = Math.max(fall, 1 - v / peak);
  }
  return fall;
};
