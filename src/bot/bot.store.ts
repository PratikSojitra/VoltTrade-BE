import { Injectable } from '@nestjs/common';
import type { ExitReason } from '../engine/exit';
import { readJson, writeJson } from '../storage/json-file';
import type { ModelState } from '../training/model.service';

/** EXTERNAL is an AI chat that answers through the MCP server. */
export type BrainName = 'RULES' | 'TRAINED' | 'AI' | 'EXTERNAL';

/**
 * Why a bot stands still at a pattern it has not judged yet. This is not a decision, so it is not in the
 * training file, and the pattern is asked about again.
 * ERROR: the service is offline, or the key or model is wrong. RATE_LIMITED: too many calls for now.
 * DAILY_CAP_REACHED: the provider's limit for the day. CALL_LIMIT_REACHED: the owner's limit for this bot.
 * WAITING_FOR_ANSWER: a chat has not answered yet.
 */
export type BlockedStatus =
  | 'ERROR'
  | 'RATE_LIMITED'
  | 'DAILY_CAP_REACHED'
  | 'CALL_LIMIT_REACHED'
  | 'WAITING_FOR_ANSWER';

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
  /** EXTERNAL only: the chat sees neither stock nor day, so it may practise on past days. Never changed later. */
  isBlind?: boolean;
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
  /** The pattern the account waits at. Missing in accounts from before this existed. */
  blocked?: { caseId: string; status: BlockedStatus } | null;
  cash: number;
  /** Trades opened and closed through this day. */
  tradedThrough: string;
  /** New patterns decided through this day. */
  decidedThrough: string;
  pending: { caseId: string; priority: number }[];
  /** Why a TAKE did not become a trade. */
  outcomes: Record<string, string>;
  /** EXTERNAL only: the chat's own words. Not in the training file, and never sent to an AI provider. */
  reasons?: Record<string, string>;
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
