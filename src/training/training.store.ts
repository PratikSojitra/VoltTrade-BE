import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname } from 'path';
import { FEATURE_NAMES, MarketDay } from '../engine/features';
import type { ExitReason } from '../engine/exit';
import type { LogisticModel } from '../engine/logistic';
import type { PatternType } from '../engine/types';
import { dataPath } from '../storage/json-file';

export const TRAINING_FILE = 'training.jsonl';

export type CaseSet = 'STRICT' | 'LOOSE';

/** What happened after the pattern. `r` is null when the open was already past the stop or target. */
export interface CaseResult {
  r: number | null;
  reason: ExitReason | 'NOT_ENTERED';
  exitDay: string;
  /** First day on which this result could be known. Never use it for decisions before that day. */
  knownDay: string;
}

/** One pattern. All prices are rescaled so the close of the pattern's day is 100. */
export interface TrainingCase {
  id: string;
  symbol: string;
  set: CaseSet;
  pattern: PatternType;
  day: string;
  windowLength: number;
  matchScore: number;
  level: number;
  stop: number;
  target: number;
  features: number[];
  market: MarketDay;
  /** Last 60 days as [open, high, low, close, volume relative to its 20-day average]. STRICT only. */
  bars?: number[][];
  result: CaseResult | null;
}

export type Action = 'TAKE' | 'SKIP' | 'ERROR';
export interface Decision {
  caseId: string;
  accountId: number;
  brain: 'RULES' | 'TRAINED' | 'AI' | 'EXTERNAL';
  /** Which AI decided, for example "Gemini" and its model name. For EXTERNAL: what the chat calls itself. */
  provider?: string;
  model?: string;
  promptVersion?: number;
  action: Action;
  confidence?: number;
  reason: string;
  tokensIn?: number;
  tokensOut?: number;
  at: string;
}

export interface TrainedModel {
  id: string;
  trainedThrough: string;
  trainedOn: number;
  model: LogisticModel;
}

type Line =
  | { type: 'meta'; version: 1; about: string; featureNames: string[] }
  | ({ type: 'case' } & TrainingCase)
  | { type: 'result'; caseId: string; result: CaseResult }
  | ({ type: 'decision' } & Decision)
  | ({ type: 'model' } & TrainedModel);

const ABOUT =
  'VoltTrade training file. One JSON object per line. Lines are only added, never changed; a "result" line completes the "case" with the same id. See docs/TRAINING_FILE.md.';

/** The one file with everything any AI can learn from: patterns, results, decisions, and trained models. */
@Injectable()
export class TrainingStore implements OnModuleInit {
  private readonly log = new Logger(TrainingStore.name);
  readonly cases = new Map<string, TrainingCase>();
  readonly models = new Map<string, TrainedModel>();
  private readonly decisions = new Map<string, Decision>();

  onModuleInit(): void {
    const file = dataPath(TRAINING_FILE);
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true });
      this.append([
        { type: 'meta', version: 1, about: ABOUT, featureNames: FEATURE_NAMES },
      ]);
      return;
    }
    let broken = 0;
    const text = readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        this.remember(JSON.parse(line) as Line);
      } catch {
        broken++; // a line cut short by a crash; the case is rebuilt from prices
      }
    }
    if (!text.endsWith('\n')) appendFileSync(file, '\n');
    if (broken)
      this.log.warn(
        `Ignored ${broken} unreadable line(s) in the training file`,
      );
  }

  private remember(line: Line): void {
    if (line.type === 'case') {
      const { type, ...item } = line;
      this.cases.set(item.id, item);
    } else if (line.type === 'result') {
      const item = this.cases.get(line.caseId);
      if (item) item.result = line.result;
    } else if (line.type === 'decision') {
      const { type, ...item } = line;
      this.decisions.set(`${item.accountId}|${item.caseId}`, item);
    } else if (line.type === 'model') {
      const { type, ...item } = line;
      this.models.set(item.id, item);
    }
  }

  private append(lines: Line[]): void {
    if (lines.length)
      appendFileSync(
        dataPath(TRAINING_FILE),
        lines.map((l) => JSON.stringify(l) + '\n').join(''),
      );
  }

  addCases(items: TrainingCase[]): void {
    const lines = items.map((item): Line => ({ type: 'case', ...item }));
    this.append(lines);
    lines.forEach((l) => this.remember(l));
  }

  addResults(items: { caseId: string; result: CaseResult }[]): void {
    const lines = items.map((item): Line => ({ type: 'result', ...item }));
    this.append(lines);
    lines.forEach((l) => this.remember(l));
  }

  addDecision(decision: Decision): void {
    const line: Line = { type: 'decision', ...decision };
    this.append([line]);
    this.remember(line);
  }

  addModel(model: TrainedModel): void {
    const line: Line = { type: 'model', ...model };
    this.append([line]);
    this.remember(line);
  }

  decision(accountId: number, caseId: string): Decision | undefined {
    return this.decisions.get(`${accountId}|${caseId}`);
  }

  allDecisions(): Decision[] {
    return [...this.decisions.values()];
  }

  /** Cases whose result was already known at the close of `day`, and that really became a trade. */
  finishedBy(
    day: string,
    set: CaseSet,
  ): (TrainingCase & { result: CaseResult & { r: number } })[] {
    return [...this.cases.values()].filter(
      (c): c is TrainingCase & { result: CaseResult & { r: number } } =>
        c.set === set &&
        c.result !== null &&
        c.result.r !== null &&
        c.result.knownDay <= day,
    );
  }
}
