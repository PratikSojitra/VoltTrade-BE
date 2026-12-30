// Writes made-up 5-minute candles of one stock, for tests without a broker. Never run it on your own data folder.
// Usage: node tools/sample-intraday.mjs <data folder> <symbol>      Needs a build (npm run build).
import { createRequire } from 'node:module';

const [folder, symbol] = process.argv.slice(2);
if (!folder || !symbol) throw new Error('Give a data folder and a symbol');
process.env.DATA_DIR = folder;
const require = createRequire(import.meta.url);
const { MarketDb } = require('../dist/market/intraday/market.db.js');
const { toTime } = require('../dist/market/intraday/session.js');

const db = new MarketDb();
let price = 1000;
for (let i = 9; i >= 0; i--) {
  const day = new Date(Date.UTC(2026, 11, 24 - i)).toISOString().slice(0, 10);
  if ([0, 6].includes(new Date(day).getUTCDay())) continue;
  const rows = Array.from({ length: 75 }, (_, k) => {
    const open = price;
    price += Math.sin(i * 7 + k / 5) * 1.5;
    return [toTime(day, '09:15') + k * 300, open, Math.max(open, price) + 1, Math.min(open, price) - 1, price, 1000 + 10 * k];
  });
  db.save(symbol, rows, [day]);
}
db.close();
