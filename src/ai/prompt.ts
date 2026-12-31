import { mean } from '../engine/math';
import { computeMetrics } from '../engine/metrics';
import { PATTERNS } from '../engine/types';
import type {
  Decision,
  TrainingCase,
  TrainingStore,
} from '../training/training.store';

/** Raise this on any wording or input change. Accounts keep the version they started with. */
export const PROMPT_VERSION = 1;

/** The question itself. Also asked in a blind chat, which answers through a tool in place of JSON. */
export const TASK = `You review one chart pattern for a paper-trading experiment on Indian large-cap stocks. No real money is used.
The trade would buy at the next day's open with the given stop and target, and close after at most 20 trading days. The round-trip cost is 0.25%.
Prices are rescaled so the latest close is 100. Volume is relative to its 20-day average. You do not know the stock or the date; do not guess them.
"R" is profit divided by the risk to the stop: -1 is a full loss.
"pastResults" covers all earlier trades of this pattern. "similarPast" covers the earlier trades whose numbers look most like this one; a few trades can be luck. "earlierDecisions" shows how earlier AI answers turned out.
Past results show that these patterns alone have little or no edge. Answer TAKE only if the bars, market, and similar trades give a specific reason to expect better than usual. Otherwise answer SKIP.`;

export const SYSTEM_PROMPT = `${TASK}
Reply with JSON only: {"action": "TAKE" or "SKIP", "confidence": number from 0 to 100, "reason": "at most two short sentences"}.`;

export type FinishedCase = TrainingCase & { result: { r: number } };
const SIMILAR = 12;
const round = (x: number, digits = 2) => Number(x.toFixed(digits));

const summary = (values: number[]) => {
  const m = computeMetrics(values);
  return {
    trades: m.trades,
    winRatePct: Math.round(100 * m.winRate),
    avgR: round(m.avgR),
  };
};

/** The earlier trades of the same pattern whose inputs are closest to this one. */
export function mostSimilar(
  current: TrainingCase,
  finished: FinishedCase[],
  n = SIMILAR,
): FinishedCase[] {
  const from = PATTERNS.length; // the pattern flags are all equal here
  const spread = current.features.map((_, j) => {
    const column = finished.map((c) => c.features[j]);
    const m = mean(column);
    return Math.sqrt(mean(column.map((v) => (v - m) ** 2))) || 1;
  });
  const distance = (c: TrainingCase) => {
    let sum = 0;
    for (let j = from; j < current.features.length; j++)
      sum += ((c.features[j] - current.features[j]) / spread[j]) ** 2;
    return sum;
  };
  return finished
    .map((c) => ({ c, d: distance(c) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map(({ c }) => c);
}

/** What the AI sees of a pattern, from what was known on its day. */
export const inputFor = (
  item: TrainingCase,
  store: Pick<TrainingStore, 'finishedBy' | 'allDecisions'>,
): object =>
  buildInput(item, store.finishedBy(item.day, 'STRICT'), store.allDecisions());

/**
 * What the AI sees. `finished` must hold only trades whose result was known by the pattern's day.
 * No stock name, date, or rupee price: broker data stays on this PC, and the AI cannot "remember" what happened next.
 */
export function buildInput(
  current: TrainingCase,
  finished: FinishedCase[],
  decisions: Decision[],
): object {
  const samePattern = finished.filter((c) => c.pattern === current.pattern);
  const similar = mostSimilar(current, samePattern);
  const resultOf = new Map(finished.map((c) => [c.id, c.result.r]));
  const outcomes = (action: string) =>
    summary(
      decisions
        .filter(
          (d) =>
            d.brain === 'AI' && d.action === action && resultOf.has(d.caseId),
        )
        .map((d) => resultOf.get(d.caseId)!),
    );
  return {
    pattern: current.pattern,
    windowBars: current.windowLength,
    matchScore: Math.round(current.matchScore),
    level: round(current.level),
    stop: round(current.stop),
    target: round(current.target),
    market: {
      aboveAvg50Pct: Math.round(100 * current.market.above50),
      return20Pct: round(100 * current.market.return20, 1),
      return60Pct: round(100 * current.market.return60, 1),
    },
    pastResults: summary(samePattern.map((c) => c.result.r)),
    similarPast: {
      ...summary(similar.map((c) => c.result.r)),
      r: similar.map((c) => round(c.result.r)),
    },
    earlierDecisions: { TAKE: outcomes('TAKE'), SKIP: outcomes('SKIP') },
    barsOldestFirst: {
      columns: ['open', 'high', 'low', 'close', 'volume'],
      rows: current.bars,
    },
  };
}
