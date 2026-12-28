/** A made-up pattern for the Test button, so testing needs no market data. */
export const SAMPLE_INPUT = {
  pattern: 'BULL_FLAG',
  windowBars: 20,
  matchScore: 64,
  level: 99.2,
  stop: 95.1,
  target: 110.4,
  market: { aboveAvg50Pct: 62, return20Pct: 1.8, return60Pct: 4 },
  pastResults: { trades: 812, winRatePct: 40, avgR: -0.05 },
  similarPast: {
    trades: 4,
    winRatePct: 50,
    avgR: 0.1,
    r: [1.4, -1.05, 1.1, -1.05],
  },
  earlierDecisions: {
    TAKE: { trades: 0, winRatePct: 0, avgR: 0 },
    SKIP: { trades: 0, winRatePct: 0, avgR: 0 },
  },
  barsOldestFirst: {
    columns: ['open', 'high', 'low', 'close', 'volume'],
    rows: Array.from({ length: 20 }, (_, i) => {
      const close = i < 10 ? 88 + i * 1.2 : 98.8 - (i - 10) * 0.25;
      const last = i === 19;
      return last
        ? [97.2, 100.3, 97, 100, 1.9]
        : [
            close - 0.4,
            close + 0.6,
            close - 0.9,
            close,
            i < 10 ? 1.3 : 0.7,
          ].map((v) => Number(v.toFixed(2)));
    }),
  },
};
