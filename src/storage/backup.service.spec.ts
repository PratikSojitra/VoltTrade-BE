import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gunzipSync } from 'zlib';
import { BackupService } from './backup.service';

it('keeps the last 14 days and touches nothing else', async () => {
  const dir = (process.env.DATA_DIR = mkdtempSync(
    join(tmpdir(), 'volttrade-'),
  ));
  delete process.env.BACKUP_DIR;
  writeFileSync(join(dir, 'training.jsonl'), 'line 1\n');
  writeFileSync(join(dir, 'candles-1d.json'), '{}');
  mkdirSync(join(dir, 'backups/my-own-copy'), { recursive: true });
  const backup = new BackupService();
  for (let i = 1; i <= 16; i++)
    await backup.run(new Date(Date.UTC(2027, 0, i, 14)));
  const names = readdirSync(join(dir, 'backups'));
  expect(names).toContain('my-own-copy');
  expect(names.filter((n) => n.startsWith('2027'))).toHaveLength(14);
  expect(backup.lastDay()).toBe('2027-01-16');
  // A second backup on the same day replaces the first.
  writeFileSync(join(dir, 'training.jsonl'), 'line 1\nline 2\n');
  await backup.run(new Date(Date.UTC(2027, 0, 16, 15)));
  const copy = join(dir, 'backups/2027-01-16');
  expect(
    gunzipSync(readFileSync(join(copy, 'training.jsonl.gz'))).toString(),
  ).toBe('line 1\nline 2\n');
  expect(existsSync(join(copy, 'candles-1d.json.gz'))).toBe(false);
});
