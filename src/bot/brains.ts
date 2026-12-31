import { HttpException, Injectable, Logger } from '@nestjs/common';
import { predict } from '../engine/logistic';
import { inputFor, SYSTEM_PROMPT } from '../ai/prompt';
import { ProvidersService } from '../ai/providers.service';
import {
  explain,
  ModelService,
  newModelState,
  takes,
} from '../training/model.service';
import {
  Action,
  CaseSet,
  TrainingCase,
  TrainingStore,
} from '../training/training.store';
import type { BlockedStatus, BotAccount, BrainName } from './bot.store';
import { ChatService } from './chat.service';

export interface Answer {
  action: Action;
  reason: string;
  confidence?: number;
  tokensIn?: number;
  tokensOut?: number;
}

/** The AI or the chat cannot answer now. `pause` means the owner has to fix something first. */
export class BrainStopped extends Error {
  constructor(
    message: string,
    readonly pause: boolean,
    readonly status: BlockedStatus = 'ERROR',
  ) {
    super(message);
  }
}

/** The rules, the AI, and a chat judge the scanner's patterns. The trained model judges the wider set it learned from. */
export const CASE_SET: Record<BrainName, CaseSet> = {
  RULES: 'STRICT',
  AI: 'STRICT',
  EXTERNAL: 'STRICT',
  TRAINED: 'LOOSE',
};

/** A typing mistake must not stop the bots for days. */
const MAX_DELAY_MS = 600_000;

/** A tenth more than needed: the provider's clock and ours differ. */
const SAFETY = 1.1;

/** Free AI plans allow only a few calls a minute. The setting of the provider counts before the one for all in .env. */
const callDelay = (callsPerMinute?: number): number => {
  if (callsPerMinute) return Math.round((60_000 / callsPerMinute) * SAFETY);
  const ms = Number(process.env.AI_CALL_DELAY_MS || 0);
  return ms > 0 ? Math.min(ms, MAX_DELAY_MS) : 0;
};

@Injectable()
export class Brains {
  private readonly log = new Logger(Brains.name);
  /** When the last call to each provider ended. */
  private readonly lastCalls = new Map<number, number>();
  /** Replaced in tests. */
  wait: (ms: number) => Promise<unknown> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms).unref());

  constructor(
    private readonly store: TrainingStore,
    private readonly models: ModelService,
    private readonly providers: ProvidersService,
    private readonly chat: ChatService,
  ) {
    const delay = process.env.AI_CALL_DELAY_MS;
    if (delay && !(Number(delay) >= 0))
      this.log.warn(
        'AI_CALL_DELAY_MS is not a number of milliseconds, so there is no delay',
      );
  }

  /** Keeps two calls to the same provider far enough apart. */
  async waitForTurn(account: BotAccount): Promise<void> {
    if (account.brain !== 'AI' || account.callsUsed >= account.maxCalls) return;
    const last = this.lastCalls.get(account.providerId!);
    if (last === undefined) return;
    const { callsPerMinute } = this.providers.get(account.providerId!);
    const ms = last + callDelay(callsPerMinute) - Date.now();
    if (ms > 0) await this.wait(ms);
  }

  async decide(account: BotAccount, item: TrainingCase): Promise<Answer> {
    if (account.brain === 'RULES')
      return { action: 'TAKE', reason: 'The rules take every pattern.' };
    if (account.brain === 'TRAINED') return this.askModel(account, item);
    if (account.brain === 'EXTERNAL') return this.askChat(account, item);
    return this.askAi(account, item);
  }

  /** The answer comes from outside, at any time. Until then the bot waits, or the pattern is missed for good. */
  private askChat(account: BotAccount, item: TrainingCase): Answer {
    if (this.chat.isMissed(account, item.day))
      return { action: 'ERROR', reason: 'No answer before the market opened' };
    throw new BrainStopped(
      this.chat.noteFor(account),
      false,
      'WAITING_FOR_ANSWER',
    );
  }

  private askModel(account: BotAccount, item: TrainingCase): Answer {
    account.modelState ??= newModelState();
    const model = this.models.update(account.modelState, item.day);
    if (!model)
      return {
        action: 'SKIP',
        reason: 'Not enough finished patterns to train on yet.',
      };
    return {
      action: takes(model, item) ? 'TAKE' : 'SKIP',
      confidence: Math.round(100 * predict(model.model, item.features)),
      reason: explain(model, item),
    };
  }

  private async askAi(
    account: BotAccount,
    item: TrainingCase,
  ): Promise<Answer> {
    if (account.callsUsed >= account.maxCalls)
      throw new BrainStopped(
        `Reached the limit of ${account.maxCalls} AI calls for this account`,
        true,
        'CALL_LIMIT_REACHED',
      );
    const input = inputFor(item, this.store);
    const client = this.clientOf(account);
    account.callsUsed++;
    const result = await client
      .decide(account.model!, SYSTEM_PROMPT, input)
      .finally(() => this.lastCalls.set(account.providerId!, Date.now()));
    if (result.ok)
      return {
        ...result.decision,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      };
    if (result.isRateLimit) account.callsUsed--;
    if (result.kind === 'CONFIG') throw new BrainStopped(result.message, true);
    if (result.kind === 'UNAVAILABLE')
      throw new BrainStopped(
        result.message,
        false,
        result.isDailyLimit
          ? 'DAILY_CAP_REACHED'
          : result.isRateLimit
            ? 'RATE_LIMITED'
            : 'ERROR',
      );
    return { action: 'ERROR', reason: result.message };
  }

  private clientOf(account: BotAccount) {
    try {
      return this.providers.client(account.providerId!);
    } catch (error) {
      // Such as a saved key that cannot be read any more.
      if (error instanceof HttpException)
        throw new BrainStopped(error.message, true);
      throw error;
    }
  }
}
