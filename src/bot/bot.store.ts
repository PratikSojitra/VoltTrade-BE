import { Injectable } from '@nestjs/common';
import type { ExitReason } from '../engine/exit';
import { readJson, writeJson } from '../storage/json-file';
import type { ModelState } from '../training/model.service';

export type BrainName = 'RULES' | 'TRAINED' | 'AI';

/** Prices and quantity are in the money of the entry day. `factor` lets later splits be applied. */
export interface PaperTrade {
  caseId: string;
  symbol: string;
  pattern: string;
  entryDay: string;
  entry: number;
  stop: number;
  target: number;
  qty: number;
  factor: number;
  exitDay?: string;
  exit?: number;
  reason?: ExitReason;
  pnl?: number;
  r?: number;
}

export interface BotAccount {
  id: number;
  name: string;
  brain: BrainName;
  providerId?: number;
  providerName?: string;
  model?: string;
  promptVersion?: number;
  startCash: number;
  riskPct: number;
  maxOpen: number;
  /** Stops an AI account after this many calls, so it cannot run up a bill. */
  maxCalls: number;
  callsUsed: number;
  startDay: string;
  /** Decisions for days before this were made on past data: practice, not live results. */
  liveFrom: string;
  isActive: boolean;
  note: string | null;
  cash: number;
  /** Trades opened and closed through this day. */
  tradedThrough: string;
  /** New patterns decided through this day. */
  decidedThrough: string;
  pending: { caseId: string; priority: number }[];
  /** Why a TAKE did not become a trade. */
  outcomes: Record<string, string>;
  trades: PaperTrade[];
  values: [string, number][];
  modelState?: ModelState;
}

const FILE = 'bot-accounts.json';

@Injectable()
export class BotStore {
  readonly accounts = readJson<BotAccount[]>(FILE, []);

  find(id: number): BotAccount | undefined {
    return this.accounts.find((a) => a.id === id);
  }
  add(account: BotAccount): void {
    this.accounts.push(account);
    this.save();
  }
  remove(id: number): void {
    this.accounts.splice(
      this.accounts.findIndex((a) => a.id === id),
      1,
    );
    this.save();
  }
  save(): void {
    writeJson(FILE, this.accounts);
  }
}
