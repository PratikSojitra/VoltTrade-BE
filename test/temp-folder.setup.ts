import { mkdtempSync, readdirSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const PREFIX = 'volttrade-tests-';
const DAY_MS = 86_400_000;

/**
 * Gives each test run one folder for everything it writes, which temp-folder.teardown.ts deletes. The tests copy
 * 15 MB of data again and again: without this they filled the disk.
 */
export default function setup(): void {
  const temp = tmpdir();
  // Left by runs that were stopped half way. Younger ones may belong to a run that is still going.
  for (const name of readdirSync(temp).filter((n) => n.startsWith(PREFIX))) {
    const old = join(temp, name);
    try {
      if (Date.now() - statSync(old).mtimeMs > DAY_MS)
        rmSync(old, { recursive: true, force: true });
    } catch {
      // In use or just deleted by another run. The next one tries again.
    }
  }
  const dir = mkdtempSync(join(temp, PREFIX));
  process.env.VOLTTRADE_TEST_TEMP = dir;
  // What tmpdir() reads, on Windows and elsewhere. The test workers start later and get these too.
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = dir;
}
