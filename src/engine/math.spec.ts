import { TEMPLATES } from './config';
import {
  cosine,
  deviation,
  dtw,
  mean,
  median,
  resample,
  wilderAtr,
  zscore,
} from './math';

describe('math', () => {
  const wave = Array.from({ length: 64 }, (_, i) => Math.sin(i / 6));
  const shifted = Array.from({ length: 64 }, (_, i) => Math.sin((i + 3) / 6));

  it('resamples by straight lines', () => {
    expect(resample([0, 1], 3)).toEqual([0, 0.5, 1]);
  });
  it('has no z-score for a flat line', () => {
    expect(zscore([5, 5, 5])).toBeNull();
  });
  it('scores identical shapes 1 and opposite shapes -1', () => {
    const z = zscore(wave)!;
    expect(cosine(z, z)).toBeCloseTo(1, 9);
    expect(
      cosine(
        z,
        z.map((v) => -v),
      ),
    ).toBeCloseTo(-1, 9);
  });
  it('forgives a small shift in time', () => {
    expect(dtw(wave, wave)).toBe(0);
    const plain = Math.sqrt(mean(wave.map((v, i) => (v - shifted[i]) ** 2)));
    expect(dtw(wave, shifted)).toBeLessThan(plain);
  });
  it('takes the 11th smallest of 20 values as the median', () => {
    expect(median(Array.from({ length: 20 }, (_, i) => 20 - i))).toBe(11);
  });
  it('gives an average range of 2 for bars that always span 2', () => {
    const close = Array.from({ length: 30 }, () => 10);
    const atr = wilderAtr(
      close.map(() => 11),
      close.map(() => 9),
      close,
    );
    expect(atr[14]).toBeCloseTo(2);
    expect(atr[29]).toBeCloseTo(2);
  });
  it('has normalised templates', () => {
    for (const t of Object.values(TEMPLATES).flatMap((x) => x ?? [])) {
      expect(t).toHaveLength(64);
      expect(mean(t)).toBeCloseTo(0, 9);
      expect(deviation(t)).toBeCloseTo(1, 9);
    }
  });
});
