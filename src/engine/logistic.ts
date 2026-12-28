import { deviation, mean } from './math';

export interface LogisticModel {
  bias: number;
  weights: number[];
  means: number[];
  deviations: number[];
  /** Median prediction on the training data. TAKE at or above it. */
  cutoff: number;
}

const STEPS = 400;
const STEP_SIZE = 0.8;
const L2 = 5;

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Logistic regression with fixed steps and no randomness: the same data always gives the same model. */
export function fitLogistic(x: number[][], won: boolean[]): LogisticModel {
  const n = x.length;
  const columns = x[0].length;
  const means: number[] = [];
  const deviations: number[] = [];
  for (let j = 0; j < columns; j++) {
    const column = x.map((row) => row[j]);
    means.push(mean(column));
    deviations.push(deviation(column) || 1);
  }
  const scaled = new Float64Array(n * columns);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < columns; j++)
      scaled[i * columns + j] = (x[i][j] - means[j]) / deviations[j];

  const weights = new Float64Array(columns);
  let bias = 0;
  for (let step = 0; step < STEPS; step++) {
    const gradient = new Float64Array(columns);
    let biasGradient = 0;
    for (let i = 0; i < n; i++) {
      let z = bias;
      for (let j = 0; j < columns; j++)
        z += weights[j] * scaled[i * columns + j];
      const error = sigmoid(z) - (won[i] ? 1 : 0);
      biasGradient += error;
      for (let j = 0; j < columns; j++)
        gradient[j] += error * scaled[i * columns + j];
    }
    bias -= (STEP_SIZE * biasGradient) / n;
    for (let j = 0; j < columns; j++)
      weights[j] -= (STEP_SIZE * (gradient[j] + L2 * weights[j])) / n;
  }

  const model = {
    bias,
    weights: [...weights],
    means,
    deviations,
    cutoff: 0,
  };
  const predictions = x.map((row) => predict(model, row)).sort((a, b) => a - b);
  model.cutoff = predictions[Math.floor(n / 2)];
  return model;
}

/** How much each input moves the prediction up or down. */
export const contributions = (m: LogisticModel, x: number[]): number[] =>
  m.weights.map((w, j) => (w * (x[j] - m.means[j])) / m.deviations[j]);

export const predict = (m: LogisticModel, x: number[]): number =>
  sigmoid(contributions(m, x).reduce((a, b) => a + b, m.bias));
