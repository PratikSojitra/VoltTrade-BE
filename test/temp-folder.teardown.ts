import { rmSync } from 'fs';

export default function teardown(): void {
  const dir = process.env.VOLTTRADE_TEST_TEMP;
  if (!dir) return;
  try {
    // Windows can hold a file for a moment after it was closed.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  } catch (error) {
    // Not worth a failed run: the setup of a later one deletes it.
    console.warn(`Could not delete ${dir}: ${String(error)}`);
  }
}
