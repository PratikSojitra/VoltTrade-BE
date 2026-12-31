import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { mkdirSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'path';
import { dataPath } from '../../storage/json-file';
import type { IntradayRow } from './session';

const TABLES = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS candle (
    symbol TEXT, t INTEGER, o INTEGER, h INTEGER, l INTEGER, c INTEGER, v INTEGER,
    PRIMARY KEY (symbol, t)) WITHOUT ROWID, STRICT;
  CREATE TABLE IF NOT EXISTS loaded (
    symbol TEXT, day TEXT,
    PRIMARY KEY (symbol, day)) WITHOUT ROWID, STRICT;`;

/**
 * 5-minute candles in data/market.db: whole paise, as traded: not adjusted for splits. The only class that knows SQLite.
 * Everything in it can be downloaded again, so it is in no backup.
 */
@Injectable()
export class MarketDb implements OnApplicationShutdown {
  private opened: DatabaseSync | null = null;

  /** Opened on first use, so the app starts without it. */
  private get db(): DatabaseSync {
    if (!this.opened) {
      const file = dataPath('market.db');
      mkdirSync(dirname(file), { recursive: true });
      this.opened = new DatabaseSync(file);
      this.opened.exec(TABLES);
    }
    return this.opened;
  }

  onApplicationShutdown(): void {
    this.close();
  }

  close(): void {
    this.opened?.close();
    this.opened = null;
  }

  /** Saves candles together with the days that are now complete: both or neither. */
  save(symbol: string, rows: IntradayRow[], completeDays: string[]): void {
    const { db } = this;
    const candle = db.prepare(
      'INSERT OR REPLACE INTO candle VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const loaded = db.prepare('INSERT OR IGNORE INTO loaded VALUES (?, ?)');
    db.exec('BEGIN');
    try {
      for (const [t, ...prices] of rows) {
        const [o, h, l, c] = prices.map((p) => Math.round(p * 100));
        candle.run(symbol, t, o, h, l, c, prices[4]);
      }
      for (const day of completeDays) loaded.run(symbol, day);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /** The last `limit` candles that start before `before`, oldest first, in rupees. */
  candles(symbol: string, limit: number, before = 2 ** 40): IntradayRow[] {
    const rows = this.db
      .prepare(
        'SELECT t, o, h, l, c, v FROM candle WHERE symbol = ? AND t < ? ORDER BY t DESC LIMIT ?',
      )
      .all(symbol, before, limit) as unknown as Record<string, number>[];
    return rows
      .reverse()
      .map(({ t, o, h, l, c, v }) => [
        t,
        o / 100,
        h / 100,
        l / 100,
        c / 100,
        v,
      ]);
  }

  /** The start of the first and the last candle. */
  span(symbol: string): { first: number; last: number } | null {
    const { first, last } = this.db
      .prepare(
        'SELECT MIN(t) AS first, MAX(t) AS last FROM candle WHERE symbol = ?',
      )
      .get(symbol) as { first: number | null; last: number | null };
    return first === null || last === null ? null : { first, last };
  }

  /** Days that need not be asked for again. Some have no candles, because the broker had none. */
  loadedDays(symbol: string): Set<string> {
    const rows = this.db
      .prepare('SELECT day FROM loaded WHERE symbol = ?')
      .all(symbol) as unknown as { day: string }[];
    return new Set(rows.map((r) => r.day));
  }
}
