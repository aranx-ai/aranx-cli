import { ClientStore, ConfigStore, CredentialStore, type Env } from './store.ts';

export const DEFAULT_API_URL = 'https://api.aranx.com';

export interface Output {
  write(text: string): void;
  isTTY: boolean;
  columns?: number;
}

/** Everything that touches the outside world, so tests can replace it. */
export interface Io {
  stdout: Output;
  stderr: Output;
  stdinIsTTY: boolean;
  readStdin(): Promise<string>;
  /** Asks a question on stderr and reads one line from the terminal. */
  prompt(question: string): Promise<string>;
  /** Opens a URL in the default browser. Returns false when it could not start one. */
  openBrowser(url: string): Promise<boolean>;
}

export interface RetryPolicy {
  /** Total tries for one request, the first included. */
  maxAttempts: number;
  /** A Retry-After longer than this is not waited for. */
  maxWaitMs: number;
  /** A request without an answer after this long fails as a network error. */
  timeoutMs: number;
  /** Wait before a retry after a network error, doubled each time. */
  networkBackoffMs: number;
}

export interface Context {
  io: Io;
  env: Env;
  fetch: typeof fetch;
  now(): number;
  sleep(ms: number): Promise<void>;
  profile: string;
  apiUrl: string;
  debug: boolean;
  /** Print JSON instead of tables. True with --json or when stdout is not a terminal. */
  json: boolean;
  /** --json was passed. */
  jsonFlag: boolean;
  color: boolean;
  configDir: string;
  config: ConfigStore;
  credentials: CredentialStore;
  clients: ClientStore;
  retry: RetryPolicy;
}

export const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 3,
  maxWaitMs: 60_000,
  networkBackoffMs: 500,
  timeoutMs: 60_000,
};

export function createStores(dir: string) {
  return {
    config: new ConfigStore(dir),
    credentials: new CredentialStore(dir),
    clients: new ClientStore(dir),
  };
}

/** Removes a trailing slash and checks the URL. */
export function normalizeApiUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`"${value}" is not a URL`);
  }
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error(`The API URL must use https: ${value}`);
  }
  return url.toString().replace(/\/+$/, '');
}

export function debugLog(ctx: Pick<Context, 'debug' | 'io'>, message: string): void {
  if (ctx.debug) ctx.io.stderr.write(`[debug] ${message}\n`);
}
