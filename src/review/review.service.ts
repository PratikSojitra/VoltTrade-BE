import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { ProvidersService } from '../ai/providers.service';
import { BotStore } from '../bot/bot.store';
import { computeMetrics } from '../engine/metrics';
import { JournalService } from '../journal/journal.service';
import { CandleStore } from '../market/candle.store';
import { daysBetween } from '../market/ist';
import { readJson, writeJson } from '../storage/json-file';
import { TrainingStore } from '../training/training.store';
import { hidePrivate } from './private-text';

const Answer = z.object({
  summary: z.string(),
  findings: z.array(z.object({ finding: z.string(), evidence: z.string() })),
  suggestions: z.array(z.string()),
});

export interface Review extends z.infer<typeof Answer> {
  id: number;
  /** null is the owner's journal; otherwise a bot account. */
  accountId: number | null;
  provider: string;
  model: string;
  trades: number;
  tokens: number;
  at: string;
}

const FILE = 'reviews.json';
const MIN_TRADES = 5;
const MAX_TRADES = 80;
const KEEP = 50;
const MAX_TEXT = 600;

const SYSTEM = `You review the record of finished paper trades (fake money) for one trader. Trades are listed in the order they closed.
"r" is profit divided by the risk at entry, after costs: -1 is a full loss. "plannedReward" is the planned gain divided by the planned loss.
Find habits that helped or hurt, using only the numbers and notes given. Give the evidence for each finding with counts or averages from the data. Do not invent facts, and do not guess stock names or dates.
With fewer than 30 trades, say clearly that this may be luck. If nothing stands out, say so.
Suggest changes to the process, such as rules to test or habits to track. Never recommend buying or selling a stock, and never promise profit.
Write simple, short English. Give at most 5 findings and at most 3 suggestions.
Reply with JSON only: {"summary": string, "findings": [{"finding": string, "evidence": string}], "suggestions": [string]}.`;

const round = (x: number) => Math.round(x * 100) / 100;

@Injectable()
export class ReviewService {
  private reviews = readJson<Review[]>(FILE, []);

  constructor(
    private readonly providers: ProvidersService,
    private readonly journal: JournalService,
    private readonly bots: BotStore,
    private readonly training: TrainingStore,
    private readonly candles: CandleStore,
  ) {}

  list(accountId: number | null): Review[] {
    return this.reviews.filter((r) => r.accountId === accountId).reverse();
  }

  async create(
    providerId: number,
    model: string,
    accountId: number | null,
  ): Promise<Review> {
    const provider = this.providers.get(providerId);
    const input =
      accountId === null ? this.journalInput() : this.botInput(accountId);
    if (input.trades.length < MIN_TRADES)
      throw new UnprocessableEntityException(
        `A review needs at least ${MIN_TRADES} closed trades. There are ${input.trades.length}.`,
      );
    const reply = await this.providers
      .client(providerId)
      .ask(model, SYSTEM, input, Answer);
    // Not 401 or 5xx: those would look like a login or backend problem to the page.
    if (!reply.ok) throw new BadRequestException(reply.message);
    const cut = (text: string) => text.slice(0, MAX_TEXT);
    const review: Review = {
      id: Math.max(0, ...this.reviews.map((r) => r.id)) + 1,
      accountId,
      provider: provider.name,
      model,
      trades: input.trades.length,
      tokens: reply.tokensIn + reply.tokensOut,
      at: new Date().toISOString(),
      summary: cut(reply.value.summary),
      findings: reply.value.findings
        .slice(0, 5)
        .map((f) => ({ finding: cut(f.finding), evidence: cut(f.evidence) })),
      suggestions: reply.value.suggestions.slice(0, 3).map(cut),
    };
    this.reviews = [...this.reviews, review].slice(-KEEP);
    writeJson(FILE, this.reviews);
    return review;
  }

  /** No stock names, dates, or prices, also not in the notes. News is only counted: its text would give the stock away. */
  private journalInput() {
    const closed = this.journal
      .overview()
      .trades.filter((t) => t.exitDay)
      .sort((a, b) => (a.exitDay! < b.exitDay! ? -1 : 1));
    // Also the stocks that have left the index since.
    const stocks = [
      ...this.candles.stocks,
      ...closed.map((t) => ({ symbol: t.symbol, name: t.symbol })),
    ];
    const trades = closed.slice(-MAX_TRADES).map((t) => ({
      pattern: t.pattern,
      daysHeld: daysBetween(t.entryDay, t.exitDay!),
      plannedReward: round((t.target - t.entry) / (t.entry - t.firstStop)),
      closedBy: t.reason,
      stopMoved:
        t.stop < t.firstStop
          ? 'further away'
          : t.stop > t.firstStop
            ? 'closer'
            : 'no',
      planChanges: t.planChanges,
      r: round(t.r),
      notes: hidePrivate(t.notes, stocks),
      newsNotes: t.news.length,
    }));
    return { trader: 'a person', totals: totals(trades), trades };
  }

  private botInput(accountId: number) {
    const account = this.bots.find(accountId);
    if (!account)
      throw new NotFoundException('That bot account does not exist');
    const closed = account.trades
      .filter((t) => t.exitDay)
      .sort((a, b) => (a.exitDay! < b.exitDay! ? -1 : 1));
    const trades = closed.slice(-MAX_TRADES).map((t) => ({
      pattern: t.pattern,
      daysHeld: daysBetween(t.entryDay, t.exitDay!),
      plannedReward: round((t.target - t.entry) / (t.entry - t.stop)),
      closedBy: t.reason,
      marketAboveAvg50Pct: Math.round(
        100 * (this.training.cases.get(t.caseId)?.market.above50 ?? 0),
      ),
      r: round(t.r!),
      reasonForEntry: this.training.decision(accountId, t.caseId)?.reason ?? '',
    }));
    return { trader: 'a trading bot', totals: totals(trades), trades };
  }
}

function totals(trades: { r: number }[]) {
  const m = computeMetrics(trades.map((t) => t.r));
  return {
    trades: m.trades,
    winRatePct: Math.round(100 * m.winRate),
    avgR: round(m.avgR),
    worstFallR: round(m.maxFallR),
  };
}
