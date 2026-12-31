import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { inputFor } from '../ai/prompt';
import { CandleStore } from '../market/candle.store';
import { istNow } from '../market/ist';
import { CaseService } from '../training/case.service';
import { PatternsService } from '../training/patterns.service';
import { TrainingCase, TrainingStore } from '../training/training.store';
import { BotAccount, BotStore } from './bot.store';
import { deadlineOf, isTooLate, opensAt } from './deadline';

/**
 * Asks an outside AI chat about patterns, and takes its answers.
 * An open bot sees stock and day, so it is asked only about the newest day, before the market opens.
 * A blind bot sees only what the AI bots see, so it can also be asked about past days.
 */
@Injectable()
export class ChatService {
  /** What each blind bot is being asked: a random id, because a pattern's own id names the stock and the day. */
  private readonly asked = new Map<number, { id: string; caseId: string }>();
  /** Replaced in tests. */
  now = (): Date => new Date();

  constructor(
    private readonly candles: CandleStore,
    private readonly cases: CaseService,
    private readonly training: TrainingStore,
    private readonly patterns: PatternsService,
    private readonly bots: BotStore,
  ) {}

  /** The patterns this bot can still answer, oldest first. */
  waiting(account: BotAccount): TrainingCase[] {
    return this.cases
      .daysAfter(account.decidedThrough)
      .filter((day) => !this.isMissed(account, day))
      .flatMap((day) => this.cases.on(day, 'STRICT'))
      .filter((c) => !this.training.decision(account.id, c.id));
  }

  isMissed(account: BotAccount, day: string): boolean {
    const through = this.candles.completeThrough ?? '';
    return !account.isBlind && isTooLate(day, through, this.now());
  }

  /**
   * The market opened on `day`, the first one after the patterns. A weekend session can open before the deadline, and
   * whoever answered after that could have seen its prices.
   */
  voidLateAnswers(account: BotAccount, day: string): void {
    if (account.brain !== 'EXTERNAL' || account.isBlind) return;
    for (const { id } of this.cases.on(account.decidedThrough, 'STRICT')) {
      const decision = this.training.decision(account.id, id);
      if (!decision || decision.action === 'ERROR') continue;
      if (new Date(decision.at) < opensAt(day)) continue;
      // A later line for the same pattern wins, so nothing in the training file is changed.
      this.training.addDecision({
        ...decision,
        action: 'ERROR',
        reason: 'Answered after the market opened',
      });
      account.pending = account.pending.filter((p) => p.caseId !== id);
    }
  }

  /** Why the bot stands still, for the owner. */
  noteFor(account: BotAccount): string {
    const waiting = this.waiting(account);
    const count = `${waiting.length} ${waiting.length === 1 ? 'pattern' : 'patterns'} to answer in the chat`;
    return account.isBlind || !waiting.length
      ? count
      : `${count} before ${this.deadlineText(waiting[0].day)}`;
  }

  factsOf(item: TrainingCase): object {
    return inputFor(item, this.training);
  }

  pendingOpen() {
    return this.active(false).map((account) => {
      const waiting = this.waiting(account);
      return {
        accountId: account.id,
        name: account.name,
        deadline: waiting.length ? this.deadlineText(waiting[0].day) : null,
        patterns: waiting.map((c) => this.describe(c)),
      };
    });
  }

  /** Nothing here may name the stock or the day, also not the name of the bot. */
  pendingBlind() {
    return this.active(true).map((account) => {
      const waiting = this.waiting(account);
      return {
        accountId: account.id,
        left: waiting.length,
        // One at a time: later bars of the same stock would show how an earlier pattern ended.
        pattern: waiting.length
          ? {
              id: this.blindId(account.id, waiting[0].id),
              facts: this.factsOf(waiting[0]),
            }
          : null,
      };
    });
  }

  /** Saves a final decision. There is no `await` in here, so two answers cannot both count. */
  answer(
    account: BotAccount,
    id: string,
    action: 'TAKE' | 'SKIP',
    reason: string,
    agent?: string,
  ): { saved: true; left: number } {
    if (account.brain !== 'EXTERNAL')
      throw new BadRequestException('This bot is not decided by a chat');
    if (!account.isActive) throw new ConflictException('This bot is paused');
    const waiting = this.waiting(account);
    const asked = this.asked.get(account.id);
    const item = account.isBlind
      ? waiting
          .slice(0, 1)
          .find((c) => asked?.id === id && asked.caseId === c.id)
      : waiting.find((c) => c.id === id);
    if (!item)
      throw new ConflictException(
        'This pattern is not waiting for an answer: it was answered already, its deadline has passed, or the id is wrong. Get the pending patterns again.',
      );
    this.training.addDecision({
      caseId: item.id,
      accountId: account.id,
      brain: 'EXTERNAL',
      ...(agent && { provider: agent }),
      ...(account.promptVersion && { promptVersion: account.promptVersion }),
      action,
      // The chat's own words can hold news and prices, which do not belong in the training file.
      reason: 'Decided by a chat',
      at: this.now().toISOString(),
    });
    account.reasons = { ...account.reasons, [item.id]: reason };
    this.bots.save();
    return { saved: true, left: waiting.length - 1 };
  }

  private active(isBlind: boolean): BotAccount[] {
    return this.bots.accounts.filter(
      (a) =>
        a.brain === 'EXTERNAL' && a.isActive && Boolean(a.isBlind) === isBlind,
    );
  }

  private blindId(accountId: number, caseId: string): string {
    let asked = this.asked.get(accountId);
    if (asked?.caseId !== caseId) {
      asked = { id: randomUUID(), caseId };
      this.asked.set(accountId, asked);
    }
    return asked.id;
  }

  /** Field by field: a pattern as the pages get it also holds its result. */
  private describe(c: TrainingCase) {
    const rupees = this.candles.closeAtOrBefore(c.symbol, c.day)! / 100;
    return {
      id: c.id,
      symbol: c.symbol,
      pattern: c.pattern,
      day: c.day,
      matchScore: c.matchScore,
      level: c.level * rupees,
      stop: c.stop * rupees,
      target: c.target * rupees,
      points: this.patterns.shape(c.id)?.points ?? [],
      facts: this.factsOf(c),
    };
  }

  private deadlineText(day: string): string {
    return `${istNow(deadlineOf(day)).day} 09:15 IST`;
  }
}
