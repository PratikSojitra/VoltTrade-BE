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
/** After this many missing trading days a stock no longer holds the others back. It is probably suspended. */
const MAX_MISSING_DAYS = 5;
const START_FILE = '../docs/agent-handoff/data/adjusted-1d-fixture.json';

const csv = (name: string): string[][] =>
  readFileSync(resolve('seed', name), 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .filter((line) => line.trim())
    .map((line) => line.split(',').map((cell) => cell.trim()));

/** The owner edits this file by hand, so a mistake must not reach the prices. */
export function readAction([symbol, exDate, factor]: string[]): Action {
  const isDay =
    /^\d{4}-\d{2}-\d{2}$/.test(exDate ?? '') &&
    !Number.isNaN(Date.parse(exDate));
  const value = Number(factor || NaN);
  if (!symbol || !isDay || !(value > 0 && value < Infinity))
    throw new Error(
      `seed/corporate_actions.csv has a wrong line: "${[symbol, exDate, factor].join(',')}". Write it as symbol,2027-01-31,2`,
    );
  return { exDate, factor: value };
}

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
    const noToken = this.stocks.find((s) => !s.token);
    if (noToken)
      throw new Error(
        `seed/angel_tokens.csv has no line for ${noToken.symbol}, which is in seed/nifty50.csv`,
      );
    for (const line of csv('corporate_actions.csv')) {
      const list = this.actions.get(line[0]) ?? [];
      list.push(readAction(line));
      this.actions.set(line[0], list);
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

  /** False for a stock that has left the index: it gets no new prices. */
  isListed(symbol: string): boolean {
    return this.stocks.some((s) => s.symbol === symbol);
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

  /** Reverses known splits and bonuses so stored rows match the unadjusted convention of this file. */
  unadjust(symbol: string, rows: Row[]): Row[] {
    return unadjust(rows, this.actionsFor(symbol));
  }

  /** The newest split or bonus among the listed stocks, if saved prices reach it. Small ones look like an ordinary move. */
  latestSplit(): (Action & { symbol: string; token: string }) | null {
    const splits = this.stocks.flatMap(({ symbol, token }) =>
      this.actionsFor(symbol)
        .filter((a) => a.factor >= 1.5)
        .filter((a) => a.exDate <= (this.lastDay(symbol) ?? ''))
        .map((a) => ({ ...a, symbol, token })),
    );
    return splits.sort((a, b) => (a.exDate < b.exDate ? 1 : -1))[0] ?? null;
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

  /** The newest saved row, in the prices of that day. */
  lastRow(symbol: string): Row | null {
    return this.file.rows[symbol]?.at(-1) ?? null;
  }

  lastDay(symbol: string): string | null {
    return this.lastRow(symbol)?.[0] ?? null;
  }

  add(symbol: string, rows: Row[]): number {
    const last = this.lastDay(symbol) ?? '';
    const fresh = rows
      .filter((r) => r[0] > last)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    this.file.rows[symbol] = [...(this.file.rows[symbol] ?? []), ...fresh];
    return fresh.length;
  }

  /** Call after adding rows. `unfinished` are the stocks that should have more rows than they got. */
  save(unfinished: ReadonlySet<string> = new Set()): void {
    this.rebuild();
    this.file.completeThrough = this.lastCommonDay(unfinished);
    writeJson(FILE, this.file);
  }

  /** The bots stop at the last day that every stock has, so a late price can never skip a trade. */
  private lastCommonDay(unfinished: ReadonlySet<string>): string | null {
    let common = this.calendar.at(-1) ?? null;
    for (const { symbol } of this.stocks) {
      const last = this.lastDay(symbol);
      const missing = this.calendar.filter((d) => d > (last ?? '')).length;
      if (!unfinished.has(symbol) && (!last || missing >= MAX_MISSING_DAYS))
        continue;
      if (!last) return this.file.completeThrough;
      if (common && last < common) common = last;
    }
    const before = this.file.completeThrough;
    return before && (!common || common < before) ? before : common;
  }
}
