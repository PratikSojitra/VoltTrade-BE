import { Injectable } from '@nestjs/common';
import { detectPatterns } from '../engine/detect';
import { followTrade, rMultiple, TradeProgress } from '../engine/exit';
import type { PatternType } from '../engine/types';
import { CandleStore } from '../market/candle.store';
import { TrainingCase, TrainingStore } from './training.store';

export interface PatternView {
  id: string;
  symbol: string;
  pattern: PatternType;
  day: string;
  matchScore: number;
  level: number;
  stop: number;
  target: number;
  status: TradeProgress['status'];
  endDay: string | null;
  /** Result of the trade the pattern suggests, once it has ended. */
  r: number | null;
}

/** The scanner's patterns in today's rupees, with what happened to each so far. */
@Injectable()
export class PatternsService {
  private cache: { key: string; views: PatternView[] } | null = null;

  constructor(
    private readonly candles: CandleStore,
    private readonly training: TrainingStore,
  ) {}

  /** Newest first. */
  all(): PatternView[] {
    const key = `${this.candles.completeThrough}|${this.training.cases.size}`;
    if (this.cache?.key !== key) {
      const views = [...this.training.cases.values()]
        .filter((c) => c.set === 'STRICT')
        .map((c) => this.view(c));
      views.sort((a, b) =>
        a.day === b.day ? (a.id < b.id ? -1 : 1) : a.day < b.day ? 1 : -1,
      );
      this.cache = { key, views };
    }
    return this.cache.views;
  }

  private view(c: TrainingCase): PatternView {
    const bars = this.candles.bars(c.symbol);
    const t = this.candles.indexOf(c.symbol, c.day)!;
    const rupees = bars.close[t] / 100;
    const [level, stop, target] = [c.level, c.stop, c.target].map(
      (x) => x * rupees,
    );
    const { status, endIndex, price } = followTrade(bars, t, stop, target);
    return {
      id: c.id,
      symbol: c.symbol,
      pattern: c.pattern,
      day: c.day,
      matchScore: c.matchScore,
      level,
      stop,
      target,
      status,
      endDay: endIndex === null ? null : bars.day[endIndex],
      r: price === null ? null : rMultiple(bars.open[t + 1], price, stop),
    };
  }

  /** The points that make up the shape, to draw it on a chart. */
  shape(id: string) {
    const c = this.training.cases.get(id);
    if (!c || c.set !== 'STRICT') return null;
    const bars = this.candles.bars(c.symbol);
    const t = this.candles.indexOf(c.symbol, c.day);
    const d = detectPatterns(bars).find(
      (x) => x.triggerIndex === t && x.pattern === c.pattern,
    );
    if (!d) return null;
    return {
      ...this.all().find((v) => v.id === id)!,
      startDay: bars.day[d.triggerIndex - d.windowLength],
      points: d.keyPoints.map((p) => ({
        label: p.label,
        day: bars.day[p.index],
        price: p.price,
      })),
    };
  }
}
