import { Injectable, Logger } from '@nestjs/common';
import { LOOSE, STRICT } from '../engine/config';
import { detectPatterns } from '../engine/detect';
import { HOLD_BARS, simulateExit } from '../engine/exit';
import { candidateFeatures, marketDays } from '../engine/features';
import { Bars, EngineDetection, PATTERNS } from '../engine/types';
import { CandleStore } from '../market/candle.store';
import {
  CaseResult,
  CaseSet,
  TrainingCase,
  TrainingStore,
} from './training.store';

const SHOWN_BARS = 60;
const round = (x: number, digits = 4) => Number(x.toFixed(digits));
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The fixed order for patterns of the same day. It decides who gets the last free slot. */
export const byStockThenPattern = (a: TrainingCase, b: TrainingCase): number =>
  a.symbol === b.symbol
    ? PATTERNS.indexOf(a.pattern) - PATTERNS.indexOf(b.pattern)
    : a.symbol < b.symbol
      ? -1
      : 1;

/** Finds patterns in the stored prices and adds them, with their results, to the training file. */
@Injectable()
export class CaseService {
  private readonly log = new Logger(CaseService.name);
  private byDay = new Map<string, TrainingCase[]>();
  /** All patterns are found up to this day. The bots must not go further. */
  private readyThrough = '';

  constructor(
    private readonly candles: CandleStore,
    private readonly store: TrainingStore,
  ) {}

  async refresh(): Promise<{ added: number; finished: number }> {
    const through = this.candles.completeThrough ?? '';
    const symbols = this.candles.symbols();
    const market = marketDays(symbols.map((s) => this.candles.bars(s)));
    const added: TrainingCase[] = [];
    const results: { caseId: string; result: CaseResult }[] = [];
    for (const symbol of symbols) {
      const bars = this.candles.bars(symbol);
      for (const [set, config] of [
        ['STRICT', STRICT],
        ['LOOSE', LOOSE],
      ] as const) {
        for (const d of detectPatterns(bars, config)) {
          const day = bars.day[d.triggerIndex];
          // The market numbers need the prices of all stocks, and a saved case never changes.
          if (day > through) continue;
          const id = `${set}:${symbol}:${d.pattern}:${day}`;
          const known = this.store.cases.get(id);
          if (known?.result) continue;
          const result = resultOf(bars, d);
          if (!known)
            added.push({
              ...describe(symbol, set, id, bars, d),
              market: market.get(day)!,
              features: candidateFeatures(bars, d, market.get(day)!),
              result,
            });
          else if (result) results.push({ caseId: id, result });
        }
      }
      await pause(); // let web requests through
    }
    this.store.addCases(added);
    this.store.addResults(results);
    this.indexByDay(through);
    this.log.log(
      `Patterns: ${added.length} new, ${results.length} finished, ${this.store.cases.size} in total`,
    );
    return { added: added.length, finished: results.length };
  }

  indexByDay(through = this.candles.completeThrough ?? ''): void {
    this.readyThrough = through;
    this.byDay = new Map();
    for (const c of this.store.cases.values()) {
      const key = `${c.set}:${c.day}`;
      const list = this.byDay.get(key);
      if (list) list.push(c);
      else this.byDay.set(key, [c]);
    }
  }

  /** Trading days after `day` whose patterns are known. */
  daysAfter(day: string): string[] {
    return this.candles
      .tradingDaysAfter(day)
      .filter((d) => d <= this.readyThrough);
  }

  /** Patterns that triggered on this day, in symbol order. */
  on(day: string, set: CaseSet): TrainingCase[] {
    return [...(this.byDay.get(`${set}:${day}`) ?? [])].sort(
      byStockThenPattern,
    );
  }

  countAfter(day: string, set: CaseSet): number {
    let n = 0;
    for (const c of this.store.cases.values())
      if (c.set === set && c.day > day) n++;
    return n;
  }
}

function describe(
  symbol: string,
  set: CaseSet,
  id: string,
  bars: Bars,
  d: EngineDetection,
) {
  const t = d.triggerIndex;
  const scale = 100 / bars.close[t];
  return {
    id,
    symbol,
    set,
    pattern: d.pattern,
    day: bars.day[t],
    windowLength: d.windowLength,
    matchScore: round(d.matchScore, 2),
    // Full precision: the bot turns these back into prices.
    level: d.level * scale,
    stop: d.stop * scale,
    target: d.target * scale,
    ...(set === 'STRICT' && { bars: rescaledBars(bars, t) }),
  };
}

export function rescaledBars(bars: Bars, t: number): number[][] {
  const scale = 100 / bars.close[t];
  const rows: number[][] = [];
  for (let i = t - SHOWN_BARS + 1; i <= t; i++) {
    const recent = bars.volume.slice(i - 20, i);
    const average = recent.reduce((a, b) => a + b, 0) / recent.length || 1;
    rows.push([
      ...[bars.open[i], bars.high[i], bars.low[i], bars.close[i]].map((p) =>
        round(p * scale, 2),
      ),
      round(bars.volume[i] / average, 2),
    ]);
  }
  return rows;
}

function resultOf(bars: Bars, d: EngineDetection): CaseResult | null {
  const outcome = simulateExit(bars, d.triggerIndex, d.stop, d.target);
  if (outcome === null) return null;
  const knownDay = bars.day[d.triggerIndex + HOLD_BARS];
  if (outcome === 'skipped')
    return {
      r: null,
      reason: 'NOT_ENTERED',
      exitDay: bars.day[d.triggerIndex + 1],
      knownDay,
    };
  return {
    r: round(outcome.r, 6),
    reason: outcome.reason,
    exitDay: bars.day[outcome.exitIndex],
    knownDay,
  };
}
