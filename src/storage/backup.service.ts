import { Injectable, Logger } from '@nestjs/common';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'fs';
import { join, resolve } from 'path';
import { pipeline } from 'stream/promises';
import { createGzip } from 'zlib';
import { istNow } from '../market/ist';
import { dataPath } from './json-file';

const KEEP = 14;
/** Prices can be downloaded again, and the broker session ends at midnight. */
const SKIP = ['candles-1d.json', 'angel-session.json'];

/** One compressed copy of the owner's data a day, for the last 14 days the app ran. */
@Injectable()
export class BackupService {
  private readonly log = new Logger(BackupService.name);

  private get folder(): string {
    return process.env.BACKUP_DIR
      ? resolve(process.env.BACKUP_DIR)
      : dataPath('backups');
  }

  /** Replaces today's copy, so the last one of the day is kept. */
  async run(now = new Date()): Promise<void> {
    const day = istNow(now).day;
    const unfinished = join(this.folder, `${day}.tmp`);
    const finished = join(this.folder, day);
    try {
      rmSync(unfinished, { recursive: true, force: true });
      mkdirSync(unfinished, { recursive: true });
      const files = readdirSync(dataPath('.'), { withFileTypes: true }).filter(
        (f) => f.isFile() && !f.name.endsWith('.tmp') && !SKIP.includes(f.name),
      );
      for (const { name } of files)
        await pipeline(
          createReadStream(dataPath(name)),
          createGzip(),
          createWriteStream(join(unfinished, `${name}.gz`)),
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
