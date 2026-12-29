import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'fs';
import { dirname, join, resolve } from 'path';

/** Everything the app saves lives in one folder, which is never committed. */
export const dataPath = (name: string): string =>
  join(resolve(process.env.DATA_DIR ?? 'data'), name);

export function readJson<T>(name: string, fallback: T): T {
  const file = dataPath(name);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as T)
    : fallback;
}

const REFUSED = ['EPERM', 'EACCES', 'EBUSY'];

/** Windows refuses to replace a file while another program, such as a virus scanner, reads it. That passes quickly. */
function swapIn(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (attempt === 8 || !REFUSED.includes(code ?? '')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
}

/** Writes a copy first and then swaps it in, so a crash cannot leave half a file. */
export function writeJson(name: string, value: unknown): void {
  const file = dataPath(name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  swapIn(`${file}.tmp`, file);
}
