import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { readJson, writeJson } from './json-file';
import {
  applyPendingImport,
  cancelImport,
  exportData,
  pendingImport,
  stageImport,
} from './transfer';

const META = '{"type":"meta","version":1}\n';
/** Makes this PC the one with this folder. */
const use = (dir: string) => (process.env.DATA_DIR = dir);
const newPc = () => use(mkdtempSync(join(tmpdir(), 'volttrade-')));

function oldPc() {
  const dir = newPc();
  writeFileSync(join(dir, 'training.jsonl'), META + '{"type":"case"}\n');
  writeJson('bot-accounts.json', [{ id: 1, providerId: 1, trades: [] }]);
  writeJson('journal.json', [{ id: 5 }]);
  writeJson('candles-1d.json', { completeThrough: '2026-12-24', rows: {} });
  writeJson('backtests/3.json', { id: 3 });
  writeJson('ai-providers.json', [
    {
      id: 1,
      name: 'Gemini',
      kind: 'OPENAI_COMPATIBLE',
      baseUrl: 'https://a.example/v1',
      encryptedKey: 'SECRET-BOX',
      keyLast4: '1234',
      callsPerMinute: 5,
    },
  ]);
  writeJson('owner.json', { username: 'me', passwordHash: 'HASH' });
  writeJson('sessions.json', { SESSION: 1 });
  writeJson('angel-session.json', { token: 'BROKER' });
  writeFileSync(join(dir, 'app-secret'), 'APP-SECRET');
  return dir;
}

describe('moving data to another PC', () => {
  it('takes no login, key, or session along', () => {
    oldPc();
    const text = gunzipSync(exportData()).toString();
    expect(text).not.toMatch(/SECRET|HASH|SESSION|BROKER|1234/);
    expect(text).toContain('Gemini');
  });

  it('replaces the data at the next start, and keeps the old data and login', () => {
    oldPc();
    const file = exportData();
    const dir = newPc();
    writeFileSync(join(dir, 'training.jsonl'), META);
    writeJson('bot-accounts.json', [{ id: 9, trades: [] }]);
    writeJson('reviews.json', [{ id: 1 }]);
    writeJson('backtests/8.json', { id: 8 });
    writeJson('owner.json', { username: 'home' });

    stageImport(file);
    // The app still runs with its own data in memory and would write over the new files.
    expect(readJson('bot-accounts.json', null)).toEqual([
      { id: 9, trades: [] },
    ]);
    expect(pendingImport()).toMatchObject({ bots: 1, journalTrades: 1 });

    applyPendingImport();
    expect(pendingImport()).toBeNull();
    expect(readJson('bot-accounts.json', null)).toMatchObject([{ id: 1 }]);
    expect(readJson('journal.json', null)).toEqual([{ id: 5 }]);
    expect(readFileSync(join(dir, 'training.jsonl'), 'utf8')).toBe(
      META + '{"type":"case"}\n',
    );
    expect(readdirSync(join(dir, 'backtests'))).toEqual(['3.json']);
    // The other PC had no reviews, so these belong to bots that are gone.
    expect(existsSync(join(dir, 'reviews.json'))).toBe(false);
    expect(readJson('owner.json', null)).toEqual({ username: 'home' });

    const [kept] = readdirSync(join(dir, 'backups'));
    expect(kept).toMatch(/^before-import-/);
    const old = (name: string) =>
      JSON.parse(readFileSync(join(dir, 'backups', kept, name), 'utf8'));
    expect(old('bot-accounts.json')).toEqual([{ id: 9, trades: [] }]);
    expect(old('backtests/8.json')).toEqual({ id: 8 });
    expect(old('reviews.json')).toEqual([{ id: 1 }]);
  });

  it('keeps the key that this PC already has for the same provider', () => {
    oldPc();
    const file = exportData();
    newPc();
    const own = {
      name: 'gemini',
      baseUrl: 'https://a.example/v1',
      encryptedKey: 'HOME-BOX',
      keyLast4: '9999',
    };
    writeJson('ai-providers.json', [
      { ...own, id: 4 },
      { ...own, id: 5, name: 'Other' },
    ]);
    stageImport(file);
    applyPendingImport();
    // The number comes from the file, because the bots in it use that number.
    expect(readJson('ai-providers.json', null)).toEqual([
      expect.objectContaining({
        id: 1,
        name: 'Gemini',
        callsPerMinute: 5,
        encryptedKey: 'HOME-BOX',
        keyLast4: '9999',
      }),
    ]);
  });

  it('never gives a key to another address', () => {
    oldPc();
    const file = exportData();
    newPc();
    writeJson('ai-providers.json', [
      {
        id: 1,
        name: 'Gemini',
        baseUrl: 'https://b.example',
        encryptedKey: 'X',
      },
    ]);
    stageImport(file);
    applyPendingImport();
    expect(JSON.stringify(readJson('ai-providers.json', null))).not.toContain(
      'encryptedKey',
    );
  });

  it('can be cancelled, and does nothing without a file', () => {
    oldPc();
    const file = exportData();
    const dir = newPc();
    stageImport(file);
    cancelImport();
    applyPendingImport();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('keeps a chat bot away from an older VoltTrade, which would skip all its patterns', () => {
    const version = () =>
      (JSON.parse(gunzipSync(exportData()).toString()) as { version: number })
        .version;
    oldPc();
    expect(version()).toBe(1);
    writeJson('bot-accounts.json', [{ id: 1, brain: 'EXTERNAL', trades: [] }]);
    expect(version()).toBe(2);
    const file = exportData();
    newPc();
    stageImport(file);
    expect(pendingImport()).toMatchObject({ bots: 1 });
  });

  const packed = (value: unknown) => gzipSync(JSON.stringify(value));
  const good = {
    app: 'volttrade',
    version: 1,
    at: '2026-12-30T00:00:00Z',
    files: { 'training.jsonl': META } as Record<string, string>,
  };
  it.each([
    ['another file', Buffer.from('hello')],
    ['another app', packed({ ...good, app: 'x' })],
    ['a newer version', packed({ ...good, version: 3 })],
    ['no training file', packed({ ...good, files: {} })],
    [
      'a path outside the folder',
      packed({ ...good, files: { ...good.files, '../evil.json': '1' } }),
    ],
    [
      'a login',
      packed({ ...good, files: { ...good.files, 'owner.json': '{}' } }),
    ],
    [
      'a damaged list',
      packed({ ...good, files: { ...good.files, 'journal.json': '[{' } }),
    ],
    [
      'the wrong content',
      packed({ ...good, files: { ...good.files, 'bot-accounts.json': '{}' } }),
    ],
  ])('refuses %s and changes nothing', (_name, file) => {
    const dir = newPc();
    expect(() => stageImport(file)).toThrow(/VoltTrade/);
    expect(readdirSync(dir)).toEqual([]);
  });
});
