import { Injectable, Logger } from '@nestjs/common';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'fs';
import { writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { promisify } from 'util';
import { gzip } from 'zlib';
import { istNow } from '../market/ist';
import { dataPath } from './json-file';

const compress = promisify(gzip);
const KEEP = 14;
/** Prices can be downloaded again, and the broker session ends at midnight. */
const SKIP = [
  'candles-1d.json',
  'angel-session.json',
  'import-pending.json',
  'market.db',
  'market.db-wal',
  'market.db-shm',
];
/** The data folder itself, and the folder of saved backtests. */
const FOLDERS = ['.', 'backtests'];

/** One compressed copy of the owner's data a day, for the last 14 days the app ran. */
@Injectable()
export class BackupService {
  private readonly log = new Logger(BackupService.name);
  private last: Promise<void> = Promise.resolve();

  private get folder(): string {
    return process.env.BACKUP_DIR
      ? resolve(process.env.BACKUP_DIR)
      : dataPath('backups');
  }

  /** Replaces today's copy, so the last one of the day is kept. One backup at a time. */
  run(now = new Date()): Promise<void> {
    this.last = this.last.then(() => this.copy(now));
    return this.last;
  }

  private async copy(now: Date): Promise<void> {
    const day = istNow(now).day;
    const unfinished = join(this.folder, `${day}.tmp`);
    const finished = join(this.folder, day);
    try {
      rmSync(unfinished, { recursive: true, force: true });
      for (const folder of FOLDERS)
        mkdirSync(join(unfinished, folder), { recursive: true });
      // Read in one go: all files are from the same moment, and none is open while the bots save.
      const files = FOLDERS.filter((folder) => existsSync(dataPath(folder)))
        .flatMap((folder) =>
          readdirSync(dataPath(folder), { withFileTypes: true })
            .filter((f) => f.isFile() && !f.name.endsWith('.tmp'))
            .map((f) => join(folder, f.name)),
        )
        .filter((name) => !SKIP.includes(name))
        .map((name) => ({ name, content: readFileSync(dataPath(name)) }));
      for (const { name, content } of files)
        await writeFile(
          join(unfinished, `${name}.gz`),
          await compress(content),
        );
      rmSync(finished, { recursive: true, force: true });
      renameSync(unfinished, finished);
      // Only folders named like a day are ever removed.
      const days = readdirSync(this.folder)
        .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
        .sort();
      for (const old of days.slice(0, -KEEP))
        rmSync(join(this.folder, old), { recursive: true, force: true });
    } catch (error) {
      this.log.error(
        'The backup failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  lastDay(): string | null {
    if (!existsSync(this.folder)) return null;
    return (
      readdirSync(this.folder)
        .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
        .sort()
        .at(-1) ?? null
    );
  }
}
