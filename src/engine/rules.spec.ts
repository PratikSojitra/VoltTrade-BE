import { bullFlag, consolidation, cupHandle, doubleBottom } from './rules';
import { makeBars } from './testing/fixture';

const line = (from: number, to: number, steps: number) =>
  Array.from(
    { length: steps },
    (_, i) => from + ((to - from) * (i + 1)) / steps,
  );

describe('bull flag', () => {
  const flag = (low: number) => [
    100,
    ...line(100, 120, 9),
    ...line(120, low, 10),
  ];
  it('measures a pole and a shallow pullback', () => {
    const s = bullFlag(makeBars(flag(114)), 0, 20, 1, 9)!;
    expect(s.stop).toBe(113.5);
    // Highest high of the last 5 bars is 116.4 + 0.5; the pole is 99.5 to 120.5.
    expect(s.level).toBeCloseTo(116.9);
    expect(s.target).toBeCloseTo(116.9 + 21);
    expect(s.keyPoints.map((k) => k.label)).toEqual([
      'base',
      'pole',
      'flagLow',
    ]);
  });
  it('rejects a pullback of more than half the pole', () => {
    expect(bullFlag(makeBars(flag(108)), 0, 20, 1, 9)).toBeNull();
  });
  it('rejects a pole that is small for this stock', () => {
    expect(bullFlag(makeBars(flag(114)), 0, 20, 6, 9)).toBeNull();
  });
  it('rejects a pole at the very end', () => {
    expect(bullFlag(makeBars(line(100, 120, 20)), 0, 20, 1, 9)).toBeNull();
  });
});

describe('double bottom', () => {
  const shape = (start: number, second: number) => [
    ...line(start, 100, 10),
    ...line(100, 110, 7),
    ...line(110, second, 7),
    ...line(second, 109, 6),
  ];
  it('uses the neck as the level and the lower low as the stop', () => {
    const s = doubleBottom(makeBars(shape(112, 101)), 0, 30, 1, 9)!;
    expect(s.level).toBe(110.5);
    expect(s.stop).toBe(99.5);
    expect(s.target).toBe(121.5);
  });
  it('rejects lows at very different prices', () => {
    expect(doubleBottom(makeBars(shape(112, 104)), 0, 30, 1, 9)).toBeNull();
  });
  it('rejects a shape with no fall before it', () => {
    expect(doubleBottom(makeBars(shape(101, 101)), 0, 30, 1, 9)).toBeNull();
  });
});

describe('cup and handle', () => {
  const cup = (rim2: number, handle: number) => [
    ...line(100, 110, 6),
    ...line(110, 90, 24),
    ...line(90, rim2, 20),
    ...line(rim2, handle, 10),
  ];
  it('puts the stop under the handle', () => {
    const s = cupHandle(makeBars(cup(110, 105)), 0, 60, 1, 9)!;
    expect(s.level).toBe(110.5);
    expect(s.stop).toBe(104.5);
    expect(s.target).toBeCloseTo(110.5 + 21);
  });
  it('rejects a deep handle', () => {
    expect(cupHandle(makeBars(cup(110, 97)), 0, 60, 1, 9)).toBeNull();
  });
  it('rejects rims at different heights', () => {
    expect(cupHandle(makeBars(cup(103, 100)), 0, 60, 1, 9)).toBeNull();
  });
});

describe('breakout consolidation', () => {
  const box = Array.from(
    { length: 20 },
    (_, i) => 100 + 3 * Math.sin(i * 1.05),
  );
  it('finds a range touched on both sides', () => {
    const b = makeBars(box);
    const s = consolidation(b, 0, 20, 2, 0.8)!;
    expect(s.level).toBe(Math.max(...b.high));
    expect(s.stop).toBe(Math.min(...b.low));
    expect(s.target).toBeCloseTo(s.level * 2 - s.stop);
  });
  it('rejects a range that is wide for this stock', () => {
    expect(consolidation(makeBars(box), 0, 20, 1, 0.8)).toBeNull();
  });
  it('counts two touches only 2 bars apart as one', () => {
    const closes = [
      100, 97, 100, 99, 97, 99, 99, 103, 99, 103, 99, 99, 99, 97, 99, 99, 99,
      99, 99, 99,
    ];
    expect(consolidation(makeBars(closes), 0, 20, 5, 0.8)).toBeNull();
  });
});
