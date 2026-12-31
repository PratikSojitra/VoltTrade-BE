import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { PROMPT_VERSION } from '../ai/prompt';
import { ProvidersService } from '../ai/providers.service';
import { computeMetrics } from '../engine/metrics';
import { CandleStore } from '../market/candle.store';
import { istNow } from '../market/ist';
import { CaseService } from '../training/case.service';
import { TrainingStore } from '../training/training.store';
import { BotRunner } from './bot.runner';
import { ChatService } from './chat.service';
import { checkAccount } from './check';
import { holdValues } from './hold';
import type { BotAccount, BrainName } from './bot.store';
import { BotStore } from './bot.store';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

class CreateAccountDto {
  @IsString() @Length(1, 60) name: string;
  @IsIn(['RULES', 'TRAINED', 'AI', 'EXTERNAL']) brain: BrainName;
  /** EXTERNAL only. */
  @IsOptional() @IsBoolean() isBlind?: boolean;
  @IsOptional() @IsInt() providerId?: number;
  @IsOptional() @IsString() @Length(1, 200) model?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) startDay?: string;
  @IsOptional() @IsNumber() @Min(10_000) @Max(100_000_000) startCash?: number;
  @IsOptional() @IsNumber() @Min(0.1) @Max(5) riskPct?: number;
  @IsOptional() @IsInt() @Min(1) @Max(20) maxOpen?: number;
  @IsOptional() @IsInt() @Min(1) @Max(5000) maxCalls?: number;
}
class UpdateAccountDto {
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(5000) maxCalls?: number;
}
class PendingQuery {
  @IsIn(['open', 'blind']) kind: 'open' | 'blind';
}
class AnswerDto {
  @IsString() @Length(1, 100) id: string;
  @IsIn(['TAKE', 'SKIP']) action: 'TAKE' | 'SKIP';
  @Transform(trim) @IsString() @Length(1, 300) reason: string;
  /** What the chat calls itself. */
  @IsOptional() @Transform(trim) @IsString() @Length(1, 60) agent?: string;
}

@Controller('bot')
export class BotController {
  private readonly holdCache = new Map<string, [string, number][]>();

  constructor(
    private readonly bots: BotStore,
    private readonly runner: BotRunner,
    private readonly training: TrainingStore,
    private readonly cases: CaseService,
    private readonly candles: CandleStore,
    private readonly providers: ProvidersService,
    private readonly chat: ChatService,
  ) {}

  @Get('accounts') list() {
    return this.bots.accounts.map((a) => this.summary(a));
  }

  /** The AI accounts side by side, on only those patterns that all of them judged. */
  @Get('compare') compare() {
    const accounts = this.bots.accounts.filter(
      (a) => a.brain === 'AI' && a.decidedThrough > a.startDay,
    );
    if (accounts.length < 2) return null;
    const decisions = accounts.map(
      (a) =>
        new Map(
          this.training
            .allDecisions()
            .filter((d) => d.accountId === a.id && d.action !== 'ERROR')
            .map((d) => [d.caseId, d.action]),
        ),
    );
    const through = accounts.map((a) => a.tradedThrough).sort()[0];
    const common = [...decisions[0].keys()].flatMap((id) => {
      const result = this.training.cases.get(id)?.result;
      const isKnown = result && result.r !== null && result.knownDay <= through;
      return isKnown && decisions.every((d) => d.has(id))
        ? [{ id, r: result.r! }]
        : [];
    });
    const metrics = (rows: { r: number }[]) =>
      computeMetrics(rows.map((x) => x.r));
    return {
      patterns: common.length,
      all: metrics(common),
      rows: accounts.map((a, k) => ({
        id: a.id,
        name: a.name,
        provider: a.providerName ?? '',
        model: a.model ?? '',
        take: metrics(common.filter((c) => decisions[k].get(c.id) === 'TAKE')),
        skip: metrics(common.filter((c) => decisions[k].get(c.id) === 'SKIP')),
      })),
    };
  }

  /** How many patterns, and so AI calls, a start day would mean. */
  @Get('estimate') estimate(@Query('startDay') startDay?: string) {
    const day = this.startFrom(startDay);
    return { startDay: day, patterns: this.cases.countAfter(day, 'STRICT') };
  }

  @Post('accounts') create(@Body() body: CreateAccountDto) {
    if (
      this.bots.accounts.some(
        (a) => a.name.toLowerCase() === body.name.trim().toLowerCase(),
      )
    )
      throw new BadRequestException('An account with this name already exists');
    if (body.isBlind && body.brain !== 'EXTERNAL')
      throw new BadRequestException('Only a chat bot can be blind');
    if (body.isBlind) this.checkNoOtherBlind();
    const startDay = this.startFrom(body.startDay);
    if (
      body.brain === 'EXTERNAL' &&
      !body.isBlind &&
      startDay !== this.candles.completeThrough
    )
      throw new BadRequestException(
        'A chat that sees stock names could look up what happened on past days. Start it at the newest day, or make a blind bot.',
      );
    if (body.brain === 'AI') {
      if (!body.providerId || !body.model)
        throw new BadRequestException('Choose an AI provider and a model');
      this.providers.get(body.providerId);
      if (!this.providers.wasTested(body.providerId, body.model))
        throw new BadRequestException('Test this model in Settings first');
    }
    const draft = this.build(body.name.trim(), body.brain, startDay, body);
    const hasBaseline = this.bots.accounts.some(
      (a) =>
        a.brain === 'RULES' &&
        a.startDay === startDay &&
        a.riskPct === draft.riskPct &&
        a.maxOpen === draft.maxOpen &&
        a.startCash === draft.startCash,
    );
    // Every account needs a "rules only" twin, or its result means nothing.
    if (body.brain !== 'RULES' && !hasBaseline)
      this.bots.add(
        this.build(this.baselineName(startDay), 'RULES', startDay, body),
      );
    const account = { ...draft, id: this.nextId() };
    this.bots.add(account);
    void this.runner.runAll();
    return this.summary(account);
  }

  /** What a chat is asked. One route for each kind, so a blind chat never sees an open question. */
  @Get('pending') pending(@Query() { kind }: PendingQuery) {
    return kind === 'blind'
      ? this.chat.pendingBlind()
      : this.chat.pendingOpen();
  }

  @Post('accounts/:id/decisions') answer(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: AnswerDto,
  ) {
    const saved = this.chat.answer(
      this.find(id),
      body.id,
      body.action,
      body.reason,
      body.agent,
    );
    void this.runner.runFree();
    return saved;
  }

  @Patch('accounts/:id') update(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateAccountDto,
  ) {
    const account = this.find(id);
    if (body.isActive && account.isBlind) this.checkNoOtherBlind(id);
    if (body.maxCalls) account.maxCalls = body.maxCalls;
    if (body.isActive !== undefined) {
      account.isActive = body.isActive;
      account.note = null;
      account.blocked = null;
    }
    this.bots.save();
    if (account.isActive) void this.runner.runAll();
    return this.summary(account);
  }

  @Delete('accounts/:id') @HttpCode(204) remove(
    @Param('id', ParseIntPipe) id: number,
  ) {
    this.find(id);
    this.bots.remove(id);
  }

  @Get('accounts/:id') detail(@Param('id', ParseIntPipe) id: number) {
    const account = this.find(id);
    const trades = account.trades.map((t) => {
      const now = this.runner.inTodaysPrices(t);
      const last = t.exitDay
        ? undefined
        : this.runner.lastPrice(t.symbol, account.tradedThrough);
      return {
        caseId: t.caseId,
        symbol: t.symbol,
        pattern: t.pattern,
        entryDay: t.entryDay,
        entry: now.entry,
        stop: now.stop,
        target: now.target,
        qty: now.qty,
        exitDay: t.exitDay ?? null,
        exit: t.exit === undefined ? null : t.exit / now.scale,
        reason: t.reason ?? null,
        last: last ?? null,
        pnl: t.pnl ?? now.qty * (last! - now.entry),
        r: t.r ?? (last! - now.entry) / (now.entry - now.stop),
      };
    });
    return {
      ...this.summary(account),
      values: account.values.map(([day, value]) => ({ day, value })),
      hold: this.hold(account).map(([day, value]) => ({ day, value })),
      trades: trades.reverse(),
      decisions: this.decisions(account),
      check: checkAccount(account, this.candles),
      training: account.modelState
        ? {
            inUse:
              this.training.models.get(account.modelState.inUse ?? '')
                ?.trainedThrough ?? null,
            trainedOn:
              this.training.models.get(account.modelState.inUse ?? '')
                ?.trainedOn ?? 0,
            waiting: account.modelState.testing.length,
            history: account.modelState.history.slice(-20).reverse(),
          }
        : null,
    };
  }

  /** The newest decisions. The pattern a stopped bot waits at comes first, with the reason in place of a decision. */
  private decisions(account: BotAccount) {
    const made = this.training
      .allDecisions()
      .filter((d) => d.accountId === account.id)
      .map((d) => ({ d, c: this.training.cases.get(d.caseId) }))
      .filter((x) => x.c)
      .sort((a, b) => (a.c!.day < b.c!.day ? 1 : a.c!.day > b.c!.day ? -1 : 0))
      .slice(0, 200)
      .map(({ d, c }) => ({
        caseId: d.caseId,
        day: c!.day,
        symbol: c!.symbol,
        pattern: c!.pattern,
        action: d.action,
        confidence: d.confidence ?? null,
        reason: account.reasons?.[d.caseId] ?? d.reason,
        outcome: account.outcomes[d.caseId] ?? null,
        /** What the trade would have made, whether or not it was taken. */
        resultR:
          c!.result && c!.result.knownDay <= account.tradedThrough
            ? c!.result.r
            : null,
      }));
    const waiting = this.training.cases.get(account.blocked?.caseId ?? '');
    if (!waiting) return made;
    return [
      {
        caseId: waiting.id,
        day: waiting.day,
        symbol: waiting.symbol,
        pattern: waiting.pattern,
        action: account.blocked!.status,
        confidence: null,
        reason: account.note ?? '',
        outcome:
          account.blocked!.status === 'WAITING_FOR_ANSWER'
            ? 'Not answered yet'
            : 'Not asked yet',
        resultR: null,
      },
      ...made,
    ];
  }

  /** Average result of the patterns the account took and skipped: does the brain choose well? */
  private choices(account: BotAccount) {
    const results: Record<'TAKE' | 'SKIP', number[]> = { TAKE: [], SKIP: [] };
    let errors = 0;
    let tokens = 0;
    for (const d of this.training.allDecisions()) {
      if (d.accountId !== account.id) continue;
      tokens += (d.tokensIn ?? 0) + (d.tokensOut ?? 0);
      if (d.action === 'ERROR') {
        errors++;
        continue;
      }
      const result = this.training.cases.get(d.caseId)?.result;
      if (
        result &&
        result.r !== null &&
        result.knownDay <= account.tradedThrough
      )
        results[d.action].push(result.r);
    }
    return {
      take: computeMetrics(results.TAKE),
      skip: computeMetrics(results.SKIP),
      errors,
      tokens,
    };
  }

  private hold(a: BotAccount): [string, number][] {
    const key = `${a.startDay}|${a.startCash}|${a.tradedThrough}`;
    let values = this.holdCache.get(key);
    if (!values) {
      values = holdValues(
        this.candles,
        a.startDay,
        a.startCash,
        a.tradedThrough,
      );
      if (this.holdCache.size > 50) this.holdCache.clear();
      this.holdCache.set(key, values);
    }
    return values;
  }

  private summary(a: BotAccount) {
    const closed = a.trades
      .filter((t) => t.exitDay)
      .sort((x, y) => (x.exitDay! < y.exitDay! ? -1 : 1));
    const value = a.values.at(-1)?.[1] ?? a.startCash;
    let peak = a.startCash;
    let worstFall = 0;
    for (const [, v] of a.values) {
      peak = Math.max(peak, v);
      worstFall = Math.max(worstFall, 1 - v / peak);
    }
    return {
      id: a.id,
      name: a.name,
      brain: a.brain,
      isBlind: a.isBlind ?? false,
      provider: a.providerName ?? null,
      model: a.model ?? null,
      startCash: a.startCash,
      riskPct: a.riskPct,
      maxOpen: a.maxOpen,
      startDay: a.startDay,
      liveFrom: a.liveFrom,
      upTo: a.tradedThrough,
      daysLeft: this.candles.tradingDaysAfter(a.decidedThrough).length,
      isActive: a.isActive,
      isRunning: this.runner.isBusyWith(a.id),
      note: a.note,
      blockedBy: a.blocked?.status ?? null,
      callsUsed: a.callsUsed,
      maxCalls: a.maxCalls,
      value,
      returnPct: 100 * (value / a.startCash - 1),
      worstFallPct: 100 * worstFall,
      /** Return of holding all index stocks since the same day. */
      holdReturnPct:
        100 * ((this.hold(a).at(-1)?.[1] ?? a.startCash) / a.startCash - 1),
      openTrades: a.trades.length - closed.length,
      closed: computeMetrics(closed.map((t) => t.r!)),
      choices: this.choices(a),
    };
  }

  private build(
    name: string,
    brain: BrainName,
    startDay: string,
    o: Partial<CreateAccountDto>,
  ): BotAccount {
    const startCash = o.startCash ?? 1_000_000;
    const isAi = brain === 'AI';
    return {
      id: this.nextId(),
      name,
      brain,
      ...(isAi && {
        providerId: o.providerId,
        providerName: this.providers.get(o.providerId!).name,
        model: o.model,
        promptVersion: PROMPT_VERSION,
      }),
      // A blind chat gets the same input as the AI bots.
      ...(brain === 'EXTERNAL' &&
        o.isBlind && { isBlind: true, promptVersion: PROMPT_VERSION }),
      startCash,
      riskPct: o.riskPct ?? 1,
      maxOpen: o.maxOpen ?? 5,
      maxCalls: o.maxCalls ?? 300,
      callsUsed: 0,
      startDay,
      liveFrom: istNow().day,
      isActive: true,
      note: null,
      cash: startCash,
      tradedThrough: startDay,
      decidedThrough: startDay,
      pending: [],
      outcomes: {},
      trades: [],
      values: [],
    };
  }

  /** The 60 days shown to one bot could hold what happened after an older pattern of the other. */
  private checkNoOtherBlind(id?: number): void {
    const other = this.bots.accounts.find(
      (a) => a.isBlind && a.isActive && a.id !== id,
    );
    if (other)
      throw new ConflictException(
        `Only one blind bot can run at a time, or its questions could give away the answers of another. Pause "${other.name}" first.`,
      );
  }

  /** Never reuses an id: old decisions in the training file keep theirs. */
  private nextId(): number {
    const used = [
      ...this.bots.accounts.map((a) => a.id),
      ...this.training.allDecisions().map((d) => d.accountId),
    ];
    return used.reduce((max, id) => Math.max(max, id), 0) + 1;
  }

  private baselineName(startDay: string): string {
    const from = new Date(startDay).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    const base = `Rules only (from ${from})`;
    let name = base;
    for (let i = 2; this.bots.accounts.some((a) => a.name === name); i++)
      name = `${base} #${i}`;
    return name;
  }

  private startFrom(startDay?: string): string {
    const latest = this.candles.completeThrough;
    if (!latest)
      throw new BadRequestException(
        'There are no prices yet. Connect Angel One first.',
      );
    if (!startDay || startDay >= latest) return latest;
    const day = this.candles.tradingDayAtOrBefore(startDay);
    if (!day || day < '2018-12-31')
      throw new BadRequestException('Choose a start day from 2019 onward');
    return day;
  }

  private find(id: number): BotAccount {
    const account = this.bots.find(id);
    if (!account)
      throw new NotFoundException('That bot account does not exist');
    return account;
  }
}
