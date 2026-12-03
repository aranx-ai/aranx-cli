import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/cli.ts';
import { type Context, createStores, DEFAULT_RETRY, type Io } from '../src/core/context.ts';
import { clearMeMemoryCache } from '../src/core/me.ts';

export interface CapturedIo extends Io {
  out: () => string;
  err: () => string;
}

export function makeIo(
  options: {
    tty?: boolean;
    stdin?: string;
    answers?: string[];
    browser?: (url: string) => Promise<boolean>;
  } = {},
): CapturedIo {
  let out = '';
  let err = '';
  const answers = [...(options.answers ?? [])];
  return {
    stdout: {
      write: (text) => {
        out += text;
      },
      isTTY: options.tty ?? false,
      columns: 120,
    },
    stderr: {
      write: (text) => {
        err += text;
      },
      isTTY: options.tty ?? false,
    },
    stdinIsTTY: options.tty ?? false,
    readStdin: async () => options.stdin ?? '',
    prompt: async (question) => {
      err += question;
      return answers.shift() ?? '';
    },
    openBrowser: options.browser ?? (async () => false),
    out: () => out,
    err: () => err,
  };
}

export async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'aranx-test-'));
}

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: string;
}

export type Handler = (request: RecordedRequest) => Response | Promise<Response>;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': status >= 400 ? 'application/problem+json' : 'application/json',
      ...headers,
    },
  });
}

/** A fetch that records every request and answers from `handler`. */
export function fakeFetch(handler: Handler): typeof fetch & { requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const request: RecordedRequest = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url,
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : '',
    };
    requests.push(request);
    return handler(request);
  }) as typeof fetch & { requests: RecordedRequest[] };
  fn.requests = requests;
  return fn;
}

export const WEBSITE_A = '11111111-1111-4111-8111-111111111111';
export const WEBSITE_B = '22222222-2222-4222-8222-222222222222';

export function meBody(
  overrides: { access?: 'read' | 'write'; write?: boolean; websites?: number } = {},
) {
  const sites = [
    {
      id: WEBSITE_A,
      name: 'Shop A',
      url: 'https://www.shop-a.com',
      role: 'ADMIN',
      organizationName: null,
      permissions: { read: true, write: overrides.write ?? true },
    },
    {
      id: WEBSITE_B,
      name: 'Blog B',
      url: 'https://blog-b.com',
      role: 'VIEWER',
      organizationName: 'Other',
      permissions: { read: true, write: false },
    },
  ].slice(0, overrides.websites ?? 2);
  return {
    user: { id: 'user_1', email: 'person@example.com', image: null },
    organization: { id: 'org_1', companyName: 'Example' },
    credential: {
      type: 'api-key',
      id: 'key_1',
      access: overrides.access ?? 'write',
      websiteIds: null,
    },
    websites: sites,
  };
}

export async function runCli(
  argv: string[],
  options: {
    fetch?: typeof fetch;
    env?: Record<string, string | undefined>;
    io?: CapturedIo;
    configDir?: string;
    sleep?: (ms: number) => Promise<void>;
  } = {},
) {
  clearMeMemoryCache();
  const io = options.io ?? makeIo();
  const configDir = options.configDir ?? (await tempDir());
  const code = await run({
    argv,
    env: { ARANX_CONFIG_DIR: configDir, ...options.env },
    io,
    fetch: options.fetch ?? fakeFetch(() => json({}, 500)),
    sleep: options.sleep ?? (async () => {}),
  });
  return { code, out: io.out(), err: io.err(), io, configDir };
}

/** A Context for unit tests of core modules. */
export async function testContext(
  overrides: Partial<Context> = {},
): Promise<Context & { io: CapturedIo }> {
  const dir = overrides.configDir ?? (await tempDir());
  const io = (overrides.io as CapturedIo | undefined) ?? makeIo();
  return {
    env: {},
    fetch: fakeFetch(() => json({}, 500)),
    now: Date.now,
    sleep: async () => {},
    profile: 'default',
    apiUrl: 'https://api.example.test',
    debug: false,
    json: true,
    jsonFlag: false,
    color: false,
    configDir: dir,
    ...createStores(dir),
    retry: { ...DEFAULT_RETRY },
    ...overrides,
    io,
  } as Context & { io: CapturedIo };
}
