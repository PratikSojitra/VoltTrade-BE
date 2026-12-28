import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import type { Bars } from '../engine/types';
import { readJson, writeJson } from '../storage/json-file';
import { Action, adjustedBars, factorAfter, Row, unadjust } from './adjustment';

interface CandleFile {
  /** Every stock has all its candles up to this day. */
  completeThrough: string | null;
  rows: Record<string, Row[]>;
}
export interface Stock {
  symbol: string;
  name: string;
  token: string;
  /** The day it joined the Nifty 50. */
  joined: string;
}

const FILE = 'candles-1d.json';
const START_FILE = '../docs/agent-handoff/data/adjusted-1d-fixture.json';

const csv = (name: string): string[][] =>
  readFileSync(resolve('seed', name), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.split(','));

/** Daily candles for the Nifty 50. Later this can read PostgreSQL instead; nothing else has to change. */
@Injectable()
export class CandleStore implements OnModuleInit {
  private readonly log = new Logger(CandleStore.name);
  private file: CandleFile = { completeThrough: null, rows: {} };
  private actions = new Map<string, Action[]>();
  private readonly cache = new Map<string, Bars>();
  private indexes = new Map<string, Map<string, number>>();
  private calendar: string[] = [];
  stocks: Stock[] = [];

  onModuleInit(): void {
    const tokens = new Map(csv('angel_tokens.csv').map(([s, t]) => [s, t]));
    const joined = new Map(csv('index_members.csv').map(([s, d]) => [s, d]));
    // Company names contain no commas; the last three columns are symbol, series, and ISIN.
    this.stocks = csv('nifty50.csv').map((c) => ({
      name: c[0],
      symbol: c.at(-3)!,
      token: tokens.get(c.at(-3)!)!,
      joined: joined.get(c.at(-3)!) ?? '9999-12-31',
    }));
    for (const [symbol, exDate, factor] of csv('corporate_actions.csv')) {
      const list = this.actions.get(symbol) ?? [];
      list.push({ exDate, factor: Number(factor) });
      this.actions.set(symbol, list);
    }
    this.file = readJson(FILE, this.file);
    if (!this.file.completeThrough) this.loadStartFile();
    this.rebuild();
  }

  private loadStartFile(): void {
    const path = resolve(process.env.START_CANDLES ?? START_FILE);
    if (!existsSync(path)) {
      this.log.warn(
        `No price history yet. Connect Angel One to download it, or put a start file at ${path}`,
      );
      return;
    }
    const adjusted = JSON.parse(readFileSync(path, 'utf8')) as Record<
      string,
      Row[]
    >;
    const rows: Record<string, Row[]> = {};
    for (const { symbol } of this.stocks)
      if (adjusted[symbol])
        rows[symbol] = unadjust(adjusted[symbol], this.actionsFor(symbol));
    const lastDays = Object.values(rows).map((r) => r.at(-1)![0]);
    this.file = { completeThrough: lastDays.sort()[0] ?? null, rows };
    writeJson(FILE, this.file);
    this.log.log(`Loaded start prices through ${this.file.completeThrough}`);
  }

  private rebuild(): void {
    this.cache.clear();
    this.indexes.clear();
    const days = new Set<string>();
    for (const rows of Object.values(this.file.rows))
      for (const r of rows) days.add(r[0]);
    this.calendar = [...days].sort();
  }

  private actionsFor(symbol: string): Action[] {
    return this.actions.get(symbol) ?? [];
  }

  get completeThrough(): string | null {
    return this.file.completeThrough;
  }

  symbols(): string[] {
    return this.stocks
      .map((s) => s.symbol)
      .filter((s) => this.file.rows[s]?.length);
  }

  bars(symbol: string): Bars {
    let bars = this.cache.get(symbol);
    if (!bars) {
      bars = adjustedBars(
        this.file.rows[symbol] ?? [],
        this.actionsFor(symbol),
      );
      this.cache.set(symbol, bars);
      this.indexes.set(symbol, new Map(bars.day.map((d, i) => [d, i])));
    }
    return bars;
  }

  indexOf(symbol: string, day: string): number | undefined {
    this.bars(symbol);
    return this.indexes.get(symbol)!.get(day);
  }

  /** Latest known close on or before the day. */
  closeAtOrBefore(symbol: string, day: string): number | undefined {
    const bars = this.bars(symbol);
    return bars.close[bars.day.findLastIndex((d) => d <= day)];
  }

  factorAfter(symbol: string, day: string): number {
    return factorAfter(this.actionsFor(symbol), day);
  }

  hasActionOn(symbol: string, day: string): boolean {
    return this.actionsFor(symbol).some((a) => a.exDate === day);
  }

  /** Trading days after `day`, up to the last complete one. */
  tradingDaysAfter(day: string): string[] {
    const end = this.completeThrough;
    return end ? this.calendar.filter((d) => d > day && d <= end) : [];
  }

  /** The last trading day on or before `day`. */
  tradingDayAtOrBefore(day: string): string | undefined {
    return this.calendar.findLast((d) => d <= day);
  }

  lastDay(symbol: string): string | null {
    return this.file.rows[symbol]?.at(-1)?.[0] ?? null;
  }

  add(symbol: string, rows: Row[]): number {
    const last = this.lastDay(symbol) ?? '';
    const fresh = rows
      .filter((r) => r[0] > last)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    this.file.rows[symbol] = [...(this.file.rows[symbol] ?? []), ...fresh];
    return fresh.length;
  }

  /** Call after adding rows. Pass the new complete day only if every stock was updated. */
  save(completeThrough?: string): void {
    if (completeThrough) this.file.completeThrough = completeThrough;
    writeJson(FILE, this.file);
    this.rebuild();
  }
}
