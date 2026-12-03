import { open, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { CliError } from './errors.ts';
import { ensurePrivateDir } from './store.ts';

export interface LockOptions {
  /** How long to wait for another process, in milliseconds. */
  timeoutMs?: number;
  /** A lock file older than this belongs to a crashed process and is removed. */
  staleMs?: number;
  pollMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn` while holding an exclusive lock file. Creating the file with O_EXCL is atomic on
 * local file systems, so only one process at a time refreshes a profile's tokens.
 */
export async function withFileLock<T>(
  file: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const staleMs = options.staleMs ?? 60_000;
  const pollMs = options.pollMs ?? 100;
  await ensurePrivateDir(dirname(file));
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      const handle = await open(file, 'wx', 0o600);
      await handle.writeFile(`${process.pid}\n`);
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const info = await stat(file);
        if (Date.now() - info.mtimeMs > staleMs) {
          await rm(file, { force: true });
          continue;
        }
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw statError;
      }
      if (Date.now() >= deadline) {
        throw new CliError(
          `Another aranx process holds ${file}. Wait for it to finish, or delete the file if no aranx process runs.`,
        );
      }
      await sleep(pollMs);
    }
  }

  try {
    return await fn();
  } finally {
    await rm(file, { force: true });
  }
}
