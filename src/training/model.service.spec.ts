import type { Metrics } from '../engine/metrics';
import { ModelService, newModelState } from './model.service';
import type {
  TrainedModel,
  TrainingCase,
  TrainingStore,
} from './training.store';
import { addDays } from '../market/ist';

/** The good model takes cases with a high first input; the bad one takes the low ones. */
const model = (
  id: string,
  trainedThrough: string,
  sign: number,
): TrainedModel => ({
  id,
  trainedThrough,
  trainedOn: 1,
  model: { bias: 0, weights: [sign], means: [0], deviations: [1], cutoff: 0.5 },
});
const cases = (n: number): TrainingCase[] =>
  Array.from({ length: n }, (_, i) => {
    const wins = i % 2 === 0;
    const day = addDays('2026-01-02', i);
    return {
      id: `c${i}`,
      symbol: 'X',
      set: 'LOOSE',
      pattern: 'BULL_FLAG',
      day,
      windowLength: 20,
      matchScore: 1,
      level: 1,
      stop: 1,
      target: 1,
      features: [wins ? 1 : -1],
      market: { above50: 0, return20: 0, return60: 0 },
      result: {
        r: wins ? 1 : -1,
        reason: 'TARGET',
        exitDay: day,
        knownDay: day,
      },
    };
  });

describe('a new model must beat the old one on patterns neither has seen', () => {
  const review = (n: number, oldSign: number, newSign: number) => {
    const models = new Map(
      [
        model('old', '2025-12-01', oldSign),
        model('new', '2026-01-01', newSign),
      ].map((m) => [m.id, m]),
    );
    const store = {
      models,
      finishedBy: (day: string) => cases(n).filter((c) => c.day <= day),
    } as unknown as TrainingStore;
    const state = {
      ...newModelState(),
      inUse: 'old',
      testing: ['new'],
      lastTrained: '2027-01-01',
    };
    new ModelService(store).update(state, '2027-01-01');
    return state;
  };
  it('waits for 100 of them', () => {
    expect(review(99, -1, 1)).toMatchObject({ inUse: 'old', testing: ['new'] });
  });
  it('takes over when it is better', () => {
    const state = review(100, -1, 1);
    expect(state).toMatchObject({ inUse: 'new', testing: [] });
    expect(state.history[0]).toMatchObject({
      promoted: true,
      candidate: { avgR: 1 } as Metrics,
    });
  });
  it('is dropped when it is not', () => {
    expect(review(100, 1, -1)).toMatchObject({ inUse: 'old', testing: [] });
  });
});
