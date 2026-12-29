// Writes made-up daily prices in the format of the starting prices, for tests on a PC without the real ones.
// The numbers are random but the same on every run. Usage: node tools/sample-prices.mjs <file>
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIRST_DAY = '2023-10-02';
const LAST_DAY = '2026-12-24';
const seed = join(dirname(fileURLToPath(import.meta.url)), '../seed/nifty50.csv');
const symbols = readFileSync(seed, 'utf8').trim().split(/\r?\n/).slice(1).map((line) => line.split(',').at(-3));

let state = 20261224;
function random() {
  state = (state + 0x6d2b79f5) >>> 0;
  let x = Math.imul(state ^ (state >>> 15), 1 | state);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const paise = (x) => Math.round(x * 100) / 100;

const days = [];
for (let t = Date.parse(FIRST_DAY); t <= Date.parse(LAST_DAY); t += 86_400_000)
  if (![0, 6].includes(new Date(t).getUTCDay())) days.push(new Date(t).toISOString().slice(0, 10));

const market = days.map(() => normal() * 0.007);
const prices = {};
for (const symbol of symbols) {
  let close = 200 + random() * 3000;
  prices[symbol] = days.map((day, i) => {
    const open = close * (1 + normal() * 0.003);
    close = open * (1 + market[i] + normal() * 0.012);
    const high = Math.max(open, close) * (1 + Math.abs(normal()) * 0.004);
    const low = Math.min(open, close) * (1 - Math.abs(normal()) * 0.004);
    return [day, paise(open), paise(high), paise(low), paise(close), Math.round(1e6 * Math.exp(normal() * 0.4))];
  });
}
writeFileSync(process.argv[2], JSON.stringify(prices));
