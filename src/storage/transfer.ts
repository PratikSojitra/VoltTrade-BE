import { BadRequestException } from '@nestjs/common';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { dataPath, readJson } from './json-file';

/** Waits in the data folder until the next start. */
const PENDING = 'import-pending.json';
const PROVIDERS = 'ai-providers.json';
const TRAINING = 'training.jsonl';
const VERSION = 1;
/** With a chat bot. A VoltTrade that does not know them refuses this file. It would pass over all their patterns for good. */
const VERSION_WITH_CHAT = 2;
const MAX_UNPACKED = 500_000_000;

/** Everything that moves. Never the login, the secret, the broker session, or an AI key. */
const LISTS = [
  'bot-accounts.json',
  'journal.json',
  'watchlist.json',
  'reviews.json',
  PROVIDERS,
];
const PRICES = 'candles-1d.json';
const BACKTEST = /^backtests\/\d+\.json$/;
const mayMove = (name: string): boolean =>
  [...LISTS, PRICES, TRAINING].includes(name) || BACKTEST.test(name);

interface Package {
  app: 'volttrade';
  version: number;
  at: string;
  files: Record<string, string>;
}
interface SavedProvider {
  name: string;
  baseUrl?: string;
  encryptedKey?: string;
  keyLast4?: string;
}

function movableFiles(): string[] {
  const backtests = existsSync(dataPath('backtests'))
    ? readdirSync(dataPath('backtests')).map((name) => `backtests/${name}`)
    : [];
  return [...LISTS, PRICES, TRAINING, ...backtests].filter(
    (name) => mayMove(name) && existsSync(dataPath(name)),
  );
}

const hasChatBot = (accounts = '[]'): boolean =>
  (JSON.parse(accounts) as { brain?: string }[]).some(
    (a) => a.brain === 'EXTERNAL',
  );

/** One compressed file with all of the owner's data. */
export function exportData(now = new Date()): Buffer {
  const files = Object.fromEntries(
    movableFiles().map((name) => [name, readFileSync(dataPath(name), 'utf8')]),
  );
  if (files[PROVIDERS])
    files[PROVIDERS] = JSON.stringify(
      (JSON.parse(files[PROVIDERS]) as SavedProvider[]).map(
        ({ encryptedKey, keyLast4, ...rest }) => rest,
      ),
    );
  const content: Package = {
    app: 'volttrade',
    version: hasChatBot(files['bot-accounts.json'])
      ? VERSION_WITH_CHAT
      : VERSION,
    at: now.toISOString(),
    files,
  };
  return gzipSync(JSON.stringify(content));
}

/** Checks the file and puts it aside. The running app keeps its data in memory, so it can only be used at the next start. */
export function stageImport(file: Buffer): void {
  const content = check(file);
  const path = dataPath(PENDING);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(content));
  renameSync(`${path}.tmp`, path);
}

export const cancelImport = (): void =>
  rmSync(dataPath(PENDING), { force: true });

export interface PendingImport {
  at: string;
  bots: number;
  journalTrades: number;
}
export function pendingImport(): PendingImport | null {
  const pending = readJson<Package | null>(PENDING, null);
  if (!pending) return null;
  const count = (name: string) =>
    (JSON.parse(pending.files[name] ?? '[]') as unknown[]).length;
  return {
    at: pending.at,
    bots: count('bot-accounts.json'),
    journalTrades: count('journal.json'),
  };
}

/**
 * Runs before the app opens its files. Copies the old data aside, then replaces it. The waiting file goes last, so
 * after a power cut the next start does it all again.
 */
export function applyPendingImport(now = new Date()): boolean {
  const pending = readJson<Package | null>(PENDING, null);
  if (!pending) return false;
  const old = movableFiles();
  const stamp = now.toISOString().slice(0, 19).replaceAll(':', '-');
  const backup = dataPath(`backups/before-import-${stamp}`);
  for (const name of old) {
    mkdirSync(dirname(join(backup, name)), { recursive: true });
    copyFileSync(dataPath(name), join(backup, name));
  }
  const files = { ...pending.files };
  if (files[PROVIDERS]) files[PROVIDERS] = withOwnKeys(files[PROVIDERS]);
  for (const [name, text] of Object.entries(files)) {
    const path = dataPath(name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
  }
  // What the other PC did not have would belong to bots that are gone.
  for (const name of old) if (!(name in files)) rmSync(dataPath(name));
  cancelImport();
  return true;
}

/** A key stays on its PC. If this one already has a key for the same provider and address, the bots can use it. */
function withOwnKeys(text: string): string {
  const own = readJson<SavedProvider[]>(PROVIDERS, []);
  return JSON.stringify(
    (JSON.parse(text) as SavedProvider[]).map((provider) => {
      const same = own.find(
        (p) =>
          p.name.toLowerCase() === provider.name.toLowerCase() &&
          p.baseUrl === provider.baseUrl,
      );
      return same?.encryptedKey
        ? {
            ...provider,
            encryptedKey: same.encryptedKey,
            keyLast4: same.keyLast4,
          }
        : provider;
    }),
  );
}

function check(file: Buffer): Package {
  let content: Package;
  try {
    content = JSON.parse(
      gunzipSync(file, { maxOutputLength: MAX_UNPACKED }).toString('utf8'),
    ) as Package;
  } catch {
    throw new BadRequestException('This is not a VoltTrade data file');
  }
  if (content?.app !== 'volttrade' || !content.files)
    throw new BadRequestException('This is not a VoltTrade data file');
  if (![VERSION, VERSION_WITH_CHAT].includes(content.version))
    throw new BadRequestException(
      'This file is from another version of VoltTrade. Update VoltTrade on both PCs first.',
    );
  const damaged = Object.entries(content.files).find(
    ([name, text]) => !mayMove(name) || !isReadable(name, text),
  );
  if (damaged || !content.files[TRAINING])
    throw new BadRequestException(
      `This VoltTrade data file is damaged (${damaged?.[0].slice(0, 60) ?? TRAINING}). Make a new one.`,
    );
  return content;
}

function isReadable(name: string, text: unknown): boolean {
  if (typeof text !== 'string') return false;
  try {
    if (name === TRAINING) {
      const first = JSON.parse(text.slice(0, text.indexOf('\n'))) as {
        type?: string;
      };
      return first.type === 'meta';
    }
    const value = JSON.parse(text) as { rows?: unknown } | null;
    if (LISTS.includes(name)) return Array.isArray(value);
    return name === PRICES
      ? typeof value?.rows === 'object'
      : value !== null && typeof value === 'object';
  } catch {
    return false;
  }
}
