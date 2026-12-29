import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import type { Bars } from '../types';

type Row = [string, number, number, number, number, number];
const FILE = join(__dirname, '../../../test-data/adjusted-1d-fixture.json');

/** Real prices are not in git. Tests that need them are skipped when the file is missing, or with SAMPLE_PRICES=1. */
export const hasFixture = !process.env.SAMPLE_PRICES && existsSync(FILE);
export const describeWithFixture = hasFixture ? describe : describe.skip;

/** The real prices, or made-up ones for tests that do not depend on exact numbers. */
export function priceFile(): string {
  return hasFixture ? resolve(FILE) : samplePriceFile();
}

/** Made-up prices of about 3 years. */
export function samplePriceFile(): string {
  const file = join(mkdtempSync(join(tmpdir(), 'volttrade-')), 'prices.json');
  execFileSync(process.execPath, ['tools/sample-prices.mjs', file]);
  return file;
}

export const rowsToBars = (rows: Row[]): Bars => ({
  day: rows.map((r) => r[0]),
  open: rows.map((r) => r[1]),
  high: rows.map((r) => r[2]),
  low: rows.map((r) => r[3]),
  close: rows.map((r) => r[4]),
  volume: rows.map((r) => r[5]),
});

export function loadFixture(): Map<string, Bars> {
  const raw = JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, Row[]>;
  return new Map(Object.entries(raw).map(([s, rows]) => [s, rowsToBars(rows)]));
}

export const head = (b: Bars, n: number): Bars => ({
  day: b.day.slice(0, n),
  open: b.open.slice(0, n),
  high: b.high.slice(0, n),
  low: b.low.slice(0, n),
  close: b.close.slice(0, n),
  volume: b.volume.slice(0, n),
});

/** Bars around the given closes, each reaching `range` above and below. */
export const makeBars = (closes: number[], range = 0.5): Bars => ({
  day: closes.map((_, i) =>
    new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10),
  ),
  open: closes,
  high: closes.map((c) => c + range),
  low: closes.map((c) => c - range),
  close: closes,
  volume: closes.map(() => 1000),
});
