import { STRICT } from './config';
import { detectPatterns } from './detect';
import { candidateFeatures, FEATURE_NAMES, marketDays } from './features';
import { fitLogistic, predict } from './logistic';
import { simulateExit } from './exit';
import {
  describeWithFixture,
  head,
  loadFixture,
  makeBars,
} from './testing/fixture';
import type { Bars } from './types';

const countBy = (names: string[]) =>
  names.reduce<Record<string, number>>(
    (n, x) => ({ ...n, [x]: (n[x] ?? 0) + 1 }),
    {},
  );

describe('detectPatterns', () => {
  it('finds nothing without enough history', () => {
    expect(
      detectPatterns(makeBars(Array.from({ length: 130 }, () => 100))),
    ).toEqual([]);
  });
});

describeWithFixture('detectPatterns on real prices', () => {
  let all: Map<string, Bars>;
  let reliance: Bars;
  beforeAll(() => {
    all = loadFixture();
    reliance = all.get('RELIANCE')!;
  });

  it('matches the prototype on all 50 stocks', () => {
    const found = [...all.values()].flatMap((b) =>
      detectPatterns(b).map((d) => d.pattern),
    );
    expect(countBy(found)).toEqual({
      BULL_FLAG: 854,
      BREAKOUT_CONSOLIDATION: 936,
      CUP_HANDLE: 88,
      DOUBLE_BOTTOM: 48,
    });
  });

  it('matches the prototype on RELIANCE', () => {
    const found = detectPatterns(reliance);
    expect(found).toHaveLength(38);
    const last = found.at(-1)!;
    expect(reliance.day[last.triggerIndex]).toBe('2025-12-19');
    expect(last).toMatchObject({
      pattern: 'BULL_FLAG',
      windowLength: 40,
      level: 1559.8,
      stop: 1517.6,
    });
    expect(last.matchScore).toBeCloseTo(62.4, 1);
    expect(last.target).toBeCloseTo(1700.1, 2);
  });

  it('never looks ahead', () => {
    const full = detectPatterns(reliance);
    for (let k = 300; k <= 2400; k += 105)
      expect(detectPatterns(head(reliance, k))).toEqual(
        full.filter((d) => d.triggerIndex < k),
      );
  });

  it('ignores windows with a split-sized gap', () => {
    const d = detectPatterns(reliance).at(-1)!;
    const cut = d.triggerIndex - 5;
    const scale = (v: number[]) => v.map((x, i) => (i >= cut ? x * 0.6 : x));
    const broken = {
      ...reliance,
      open: scale(reliance.open),
      high: scale(reliance.high),
      low: scale(reliance.low),
      close: scale(reliance.close),
    };
    const after = detectPatterns(broken).filter(
      (x) => x.triggerIndex >= cut && x.triggerIndex <= cut + 20,
    );
    expect(after).toEqual([]);
  });

  it('gives the model the same 20 inputs as the prototype', () => {
    const market = marketDays([...all.values()]);
    const d = detectPatterns(reliance, STRICT).find(
      (x) => reliance.day[x.triggerIndex] === '2025-06-26',
    )!;
    const x = candidateFeatures(reliance, d, market.get('2025-06-26')!);
    expect(x).toHaveLength(FEATURE_NAMES.length);
    expect(x.map((v) => +v.toFixed(4))).toEqual([
      0, 0, 0, 1, 0.6434, 0.507, 0.5, 0.8066, 1.3335, -0.5212, 0.6094, 0.6517,
      -0.3527, 0.4326, 0.2733, 0.5095, 0.78, 0.3313, 0.5031, 0.8961,
    ]);
    expect(
      simulateExit(reliance, d.triggerIndex, d.stop, d.target),
    ).toMatchObject({ reason: 'TIMEOUT' });
  });
});

describe('logistic model', () => {
  const x = Array.from({ length: 200 }, (_, i) => [i / 200, 7]);
  const won = x.map(([v]) => v > 0.5);
  it('learns an obvious rule and ignores a constant input', () => {
    const m = fitLogistic(x, won);
    expect(predict(m, [0.9, 7])).toBeGreaterThan(0.7);
    expect(predict(m, [0.1, 7])).toBeLessThan(0.3);
    expect(m.weights[1]).toBeCloseTo(0, 9);
  });
  it('always gives the same model for the same data', () => {
    expect(fitLogistic(x, won)).toEqual(fitLogistic(x, won));
  });
});
