import { HttpException, Injectable } from '@nestjs/common';
import { predict } from '../engine/logistic';
import { buildInput, FinishedCase, SYSTEM_PROMPT } from '../ai/prompt';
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
import type { BotAccount, BrainName } from './bot.store';

export interface Answer {
  action: Action;
  reason: string;
  confidence?: number;
  tokensIn?: number;
  tokensOut?: number;
}

/** The AI cannot answer now. `pause` means the owner has to fix something first. */
export class BrainStopped extends Error {
  constructor(
    message: string,
    readonly pause: boolean,
  ) {
    super(message);
  }
}

/** The rules and the AI judge the scanner's patterns. The trained model judges the wider set it learned from. */
export const CASE_SET: Record<BrainName, CaseSet> = {
  RULES: 'STRICT',
  AI: 'STRICT',
  TRAINED: 'LOOSE',
};

@Injectable()
export class Brains {
  constructor(
    private readonly store: TrainingStore,
    private readonly models: ModelService,
    private readonly providers: ProvidersService,
  ) {}

  async decide(account: BotAccount, item: TrainingCase): Promise<Answer> {
    if (account.brain === 'RULES')
      return { action: 'TAKE', reason: 'The rules take every pattern.' };
    if (account.brain === 'TRAINED') return this.askModel(account, item);
    return this.askAi(account, item);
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
      );
    const finished = this.store.finishedBy(
      item.day,
      'STRICT',
    ) as FinishedCase[];
    const input = buildInput(item, finished, this.store.allDecisions());
    const client = this.clientOf(account);
    account.callsUsed++;
    const result = await client.decide(account.model!, SYSTEM_PROMPT, input);
    if (result.ok)
      return {
        ...result.decision,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      };
    if (result.isRateLimit) account.callsUsed--;
    if (result.kind === 'CONFIG') throw new BrainStopped(result.message, true);
    if (result.kind === 'UNAVAILABLE')
      throw new BrainStopped(result.message, false);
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
