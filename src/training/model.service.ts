import { Injectable } from '@nestjs/common';
import { contributions, fitLogistic, predict } from '../engine/logistic';
import { FEATURE_NAMES } from '../engine/features';
import { computeMetrics, Metrics } from '../engine/metrics';
import { daysBetween } from '../market/ist';
import { TrainedModel, TrainingCase, TrainingStore } from './training.store';

const RETRAIN_DAYS = 7;
const MIN_TRAINING_CASES = 300;
const TEST_CASES = 100;
const MIN_PICKS = 30;

/** Which model an account uses, and which newer ones still have to prove themselves. */
export interface ModelState {
  inUse: string | null;
  testing: string[];
  lastTrained: string | null;
  history: {
    day: string;
    modelId: string;
    promoted: boolean;
    inUse: Metrics;
    candidate: Metrics;
  }[];
}
export const newModelState = (): ModelState => ({
  inUse: null,
  testing: [],
  lastTrained: null,
  history: [],
});

/** The app's own model. It retrains weekly, but a new model takes over only after beating the old one on patterns neither has seen. */
@Injectable()
export class ModelService {
  constructor(private readonly store: TrainingStore) {}

  update(state: ModelState, day: string): TrainedModel | null {
    if (
      !state.lastTrained ||
      daysBetween(state.lastTrained, day) >= RETRAIN_DAYS
    ) {
      const model = this.train(day);
      if (!model) return null;
      state.lastTrained = day;
      if (state.inUse) state.testing.push(model.id);
      else state.inUse = model.id;
    }
    this.review(state, day);
    return this.store.models.get(state.inUse!) ?? null;
  }

  private train(day: string): TrainedModel | null {
    const id = `logistic:${day}`;
    const known = this.store.models.get(id);
    if (known) return known;
    const cases = this.store.finishedBy(day, 'LOOSE');
    if (cases.length < MIN_TRAINING_CASES) return null;
    const model: TrainedModel = {
      id,
      trainedThrough: day,
      trainedOn: cases.length,
      model: fitLogistic(
        cases.map((c) => c.features),
        cases.map((c) => c.result.r > 0),
      ),
    };
    this.store.addModel(model);
    return model;
  }

  private review(state: ModelState, day: string): void {
    if (!state.testing.length) return;
    const current = this.store.models.get(state.inUse!)!;
    const finished = this.store
      .finishedBy(day, 'LOOSE')
      .sort((a, b) =>
        a.result.exitDay < b.result.exitDay
          ? -1
          : a.result.exitDay > b.result.exitDay
            ? 1
            : 0,
      );
    let best: { id: string; candidate: Metrics } | null = null;
    const waiting: string[] = [];
    for (const id of state.testing) {
      const model = this.store.models.get(id)!;
      const unseen = finished.filter((c) => c.day > model.trainedThrough);
      if (unseen.length < TEST_CASES) {
        waiting.push(id);
        continue;
      }
      const [inUse, candidate] = [current, model].map((m) =>
        computeMetrics(
          unseen.filter((c) => takes(m, c)).map((c) => c.result.r),
        ),
      );
      const passes = beats(candidate, inUse);
      state.history.push({
        day,
        modelId: id,
        promoted: false,
        inUse,
        candidate,
      });
      if (passes && (!best || candidate.avgR > best.candidate.avgR))
        best = { id, candidate };
    }
    state.testing = waiting;
    if (best) {
      state.inUse = best.id;
      state.history.find(
        (h) => h.modelId === best.id && h.day === day,
      )!.promoted = true;
      // Models older than the new one can no longer be tested fairly against it.
      state.testing = waiting.filter(
        (id) =>
          this.store.models.get(id)!.trainedThrough >
          this.store.models.get(best.id)!.trainedThrough,
      );
    }
  }
}

export const beats = (candidate: Metrics, inUse: Metrics): boolean =>
  candidate.trades >= MIN_PICKS &&
  candidate.avgR > inUse.avgR &&
  candidate.maxFallR <= inUse.maxFallR;

export const takes = (m: TrainedModel, c: TrainingCase): boolean =>
  predict(m.model, c.features) >= m.model.cutoff;

/** The three inputs that moved the prediction most, in words. */
export function explain(m: TrainedModel, c: TrainingCase): string {
  const parts = contributions(m.model, c.features)
    .map((v, i) => ({ v, name: FEATURE_NAMES[i].replaceAll('_', ' ') }))
    .sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
    .slice(0, 3)
    .map(({ v, name }) => `${name} (${v > 0 ? 'helps' : 'hurts'})`);
  const chance = Math.round(100 * predict(m.model, c.features));
  return `Model estimate ${chance}%, needs ${Math.round(100 * m.model.cutoff)}%. Main inputs: ${parts.join(', ')}.`;
}
