import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ExitCode } from '../src/core/errors.ts';
import { commands } from '../src/generated/commands.ts';
import {
  fakeFetch,
  json,
  makeIo,
  meBody,
  type RecordedRequest,
  runCli,
  tempDir,
  WEBSITE_A,
  WEBSITE_B,
} from './helpers.ts';

const KEY = { ARANX_API_KEY: 'aranx_user_testkey000000' };

/** An API with /v1/me, /v1/websites, and a keyword resource. */
function api(
  options: {
    me?: ReturnType<typeof meBody>;
    extra?: (request: RecordedRequest) => Response | undefined;
  } = {},
) {
  const me = options.me ?? meBody();
  return fakeFetch((request) => {
    const extra = options.extra?.(request);
    if (extra) return extra;
    const path = request.url.pathname;
    if (path === '/v1/me') return json(me);
    if (path === '/v1/websites') {
      return json({
        data: me.websites.map(({ id, name, url }) => ({ id, name, url })),
        nextCursor: null,
        hasMore: false,
      });
    }
    if (path.endsWith('/keywords') && request.method === 'POST')
      return json({ id: 'k9', ...JSON.parse(request.body) }, 201);
    if (/\/keywords\/[^/]+$/.test(path)) {
      if (request.method === 'DELETE') return new Response(null, { status: 204 });
      return json({ id: 'k1', keyword: 'running shoes' }, 200, { etag: '"v1"' });
    }
    return json({ code: 'not_found', title: 'Not found', status: 404, detail: path }, 404);
  });
}

const calls = (fetch: { requests: RecordedRequest[] }, method: string, suffix: string) =>
  fetch.requests.filter(
    (request) => request.method === method && request.url.pathname.endsWith(suffix),
  );

describe('permission gating', () => {
  it('refuses a write with a read-only credential before calling the API', async () => {
    const fetch = api({ me: meBody({ access: 'read' }) });
    const result = await runCli(
      ['keywords', 'create', '--keyword', 'shoes', '--website', WEBSITE_A],
      { fetch, env: KEY },
    );
    expect(result.code).toBe(ExitCode.permission);
    expect(result.err).toContain('this credential is read-only');
    expect(calls(fetch, 'POST', '/keywords')).toHaveLength(0);
  });

  it('refuses a write on a website the caller can only read', async () => {
    const fetch = api();
    const result = await runCli(
      ['keywords', 'create', '--keyword', 'shoes', '--website', WEBSITE_B],
      { fetch, env: KEY },
    );
    expect(result.code).toBe(ExitCode.permission);
    expect(result.err).toContain('You can read Blog B but not change it (role VIEWER).');
    expect(calls(fetch, 'POST', '/keywords')).toHaveLength(0);
  });

  it('refuses a dry run with a read-only credential and says why', async () => {
    const fetch = api({ me: meBody({ access: 'read' }) });
    const result = await runCli(
      ['keywords', 'create', '--keyword', 'shoes', '--dry-run', '--website', WEBSITE_A],
      { fetch, env: KEY },
    );
    expect(result.code).toBe(ExitCode.permission);
    expect(result.err).toContain('A dry run of "aranx keywords create" writes nothing');
    expect(result.err).toContain('needs write access');
    expect(calls(fetch, 'POST', '/keywords')).toHaveLength(0);
  });

  it('refuses `aranx api` writes with a read-only credential before calling the API', async () => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      const fetch = api({ me: meBody({ access: 'read' }) });
      const result = await runCli(
        ['api', method, '/v1/websites/{websiteId}/keywords', '--website', WEBSITE_A],
        { fetch, env: KEY },
      );
      expect(result.code, method).toBe(ExitCode.permission);
      expect(result.err).toContain('this credential is read-only');
      expect(result.err).toContain('personal key with write access');
      expect(fetch.requests.filter((request) => request.method === method)).toHaveLength(0);
    }
  });

  it('refuses `aranx api` writes on a website the caller can only read', async () => {
    const fetch = api();
    const result = await runCli(
      ['api', 'POST', `/v1/websites/${WEBSITE_B}/keywords`, '--data', '{"keyword":"x"}'],
      { fetch, env: KEY },
    );
    expect(result.code).toBe(ExitCode.permission);
    expect(calls(fetch, 'POST', '/keywords')).toHaveLength(0);
  });

  it('lets `aranx api` GET through with a read-only credential', async () => {
    const fetch = api({ me: meBody({ access: 'read' }) });
    const result = await runCli(['api', 'GET', `/v1/websites/${WEBSITE_A}/keywords/k1`], {
      fetch,
      env: KEY,
    });
    expect(result.code, result.err).toBe(0);
  });

  it('allows reads with a read-only credential', async () => {
    const fetch = api({ me: meBody({ access: 'read' }) });
    const result = await runCli(['keywords', 'get', 'k1', '--website', WEBSITE_A], {
      fetch,
      env: KEY,
    });
    expect(result.code).toBe(0);
    expect(calls(fetch, 'GET', '/v1/me')).toHaveLength(0);
  });

  it('marks write commands in help', async () => {
    const result = await runCli(['keywords', '--help'], { io: makeIo({ tty: true }) });
    expect(result.code).toBe(0);
    expect(result.out).toContain('create  Plan a keyword [needs write access]');
    expect(result.out).toContain('[needs write access, asks to confirm]');
  });
});

describe('danger operations', () => {
  it('refuses without --yes when no terminal is attached', async () => {
    const fetch = api();
    const result = await runCli(['keywords', 'delete', 'k1', '--website', WEBSITE_A], {
      fetch,
      env: KEY,
    });
    expect(result.code).toBe(ExitCode.usage);
    expect(result.err).toContain('Pass --yes');
    expect(calls(fetch, 'DELETE', '/keywords/k1')).toHaveLength(0);
  });

  it('runs with --yes', async () => {
    const fetch = api();
    const result = await runCli(['keywords', 'delete', 'k1', '--website', WEBSITE_A, '--yes'], {
      fetch,
      env: KEY,
    });
    expect(result.code).toBe(0);
    expect(calls(fetch, 'DELETE', '/keywords/k1')).toHaveLength(1);
  });

  it('asks in a terminal and stops on "n"', async () => {
    const fetch = api();
    const io = makeIo({ tty: true, answers: ['n'] });
    const result = await runCli(['keywords', 'delete', 'k1', '--website', WEBSITE_A], {
      fetch,
      env: KEY,
      io,
    });
    expect(result.err).toContain('Continue? [y/N]');
    expect(result.code).toBe(ExitCode.generic);
    expect(calls(fetch, 'DELETE', '/keywords/k1')).toHaveLength(0);
  });
});

describe('website selection', () => {
  it('resolves --website by name and by URL', async () => {
    for (const value of ['shop a', 'shop-a.com', 'https://www.shop-a.com/']) {
      const fetch = api();
      const result = await runCli(['keywords', 'get', 'k1', '--website', value], {
        fetch,
        env: KEY,
      });
      expect(result.code).toBe(0);
      expect(fetch.requests.at(-1)!.url.pathname).toBe(`/v1/websites/${WEBSITE_A}/keywords/k1`);
    }
  });

  it('uses the only website when there is one', async () => {
    const fetch = api({ me: meBody({ websites: 1 }) });
    const result = await runCli(['keywords', 'get', 'k1'], { fetch, env: KEY });
    expect(result.code).toBe(0);
    expect(fetch.requests.at(-1)!.url.pathname).toBe(`/v1/websites/${WEBSITE_A}/keywords/k1`);
  });

  it('asks for --website when there are several', async () => {
    const result = await runCli(['keywords', 'get', 'k1'], { fetch: api(), env: KEY });
    expect(result.code).toBe(ExitCode.usage);
    expect(result.err).toContain('aranx websites use');
  });

  it('stores a default with `websites use` and prefers it over ARANX_WEBSITE', async () => {
    const configDir = await tempDir();
    const use = await runCli(['websites', 'use', 'Blog B'], { fetch: api(), env: KEY, configDir });
    expect(use.code).toBe(0);
    const fetch = api();
    const result = await runCli(['keywords', 'get', 'k1'], {
      fetch,
      env: { ...KEY, ARANX_WEBSITE: WEBSITE_A },
      configDir,
    });
    expect(result.code).toBe(0);
    expect(fetch.requests.at(-1)!.url.pathname).toBe(`/v1/websites/${WEBSITE_B}/keywords/k1`);
  });

  it('reports an unknown website with exit code 5', async () => {
    const result = await runCli(['keywords', 'get', 'k1', '--website', 'nope.com'], {
      fetch: api(),
      env: KEY,
    });
    expect(result.code).toBe(ExitCode.notFound);
  });
});

describe('requests', () => {
  it('sends path, query arrays, and the body', async () => {
    const fetch = api({
      extra: (request) =>
        request.url.pathname.endsWith('/articles')
          ? json({ data: [], nextCursor: null, hasMore: false })
          : undefined,
    });
    const result = await runCli(
      ['articles', 'list', '--website', WEBSITE_A, '--status', 'DRAFT,PUBLISHED', '--q', 'shoe'],
      { fetch, env: KEY },
    );
    expect(result.code, result.err).toBe(0);
    const url = fetch.requests.at(-1)!.url;
    expect(url.searchParams.getAll('status')).toEqual(['DRAFT', 'PUBLISHED']);
    expect(url.searchParams.get('q')).toBe('shoe');

    const create = api();
    await runCli(
      [
        'keywords',
        'create',
        '--website',
        WEBSITE_A,
        '--keyword',
        'trail shoes',
        '--dry-run',
        '--data',
        '{"keyword":"x","steering":{"instructions":"y"}}',
      ],
      { fetch: create, env: KEY },
    );
    const post = calls(create, 'POST', '/keywords')[0]!;
    expect(JSON.parse(post.body)).toEqual({
      keyword: 'trail shoes',
      dryRun: true,
      steering: { instructions: 'y' },
    });
    expect(post.headers.get('content-type')).toBe('application/json');
    expect(post.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('passes --if-match and --idempotency-key', async () => {
    const fetch = api({
      extra: (request) => (request.method === 'PATCH' ? json({ id: 'k1' }) : undefined),
    });
    const result = await runCli(
      [
        'keywords',
        'update',
        'k1',
        '--website',
        WEBSITE_A,
        '--scheduled-date',
        'null',
        '--if-match',
        '"v1"',
        '--idempotency-key',
        'my-key',
      ],
      { fetch, env: KEY },
    );
    expect(result.code, result.err).toBe(0);
    const patch = calls(fetch, 'PATCH', '/keywords/k1')[0]!;
    expect(patch.headers.get('if-match')).toBe('"v1"');
    expect(patch.headers.get('idempotency-key')).toBe('my-key');
    expect(JSON.parse(patch.body)).toEqual({ scheduledDate: null });
  });

  it('explains a 428 answer', async () => {
    const fetch = api({
      extra: (request) =>
        request.method === 'PATCH'
          ? json(
              {
                code: 'precondition_required',
                title: 'If-Match required',
                status: 428,
                detail: 'Send If-Match.',
                requestId: 'r1',
              },
              428,
            )
          : undefined,
    });
    const result = await runCli(
      ['keywords', 'update', 'k1', '--website', WEBSITE_A, '--data', '{"steering":{"links":[]}}'],
      { fetch, env: KEY },
    );
    expect(result.code).toBe(ExitCode.conflict);
    expect(result.err).toContain('This change needs --if-match <etag>');
    expect(result.err).toContain('aranx keywords get');
    expect(result.err).toContain('Request ID: r1');
  });

  it('shows the ETag in the key/value view', async () => {
    const io = makeIo({ tty: true });
    const fetch = fakeFetch(() =>
      json({ id: 'k1', keyword: 'running shoes' }, 200, { etag: '"v7"' }),
    );
    const result = await runCli(['keywords', 'get', 'k1', '--website', WEBSITE_A], {
      fetch,
      env: { ...KEY, NO_COLOR: '1' },
      io,
    });
    expect(result.out).toMatch(/ETag\s+"v7"/);
    expect(result.out).toMatch(/keyword\s+running shoes/);
  });

  it('writes the raw article body for --format markdown', async () => {
    const fetch = fakeFetch(() =>
      json({ id: 'a1', format: 'markdown', content: '# Hello\n\nBody' }),
    );
    const result = await runCli(
      ['articles', 'get', 'a1', '--website', WEBSITE_A, '--format', 'markdown'],
      { fetch, env: KEY },
    );
    expect(result.code).toBe(0);
    expect(result.out).toBe('# Hello\n\nBody\n');
    expect(fetch.requests[0]!.url.searchParams.get('format')).toBe('markdown');
    const asJson = await runCli(
      ['articles', 'get', 'a1', '--website', WEBSITE_A, '--format', 'markdown', '--json'],
      { fetch, env: KEY },
    );
    expect(JSON.parse(asJson.out).content).toBe('# Hello\n\nBody');
  });

  it('prints a table in a terminal and JSON when piped', async () => {
    const page = {
      data: [{ id: 'k1', keyword: 'shoes', status: 'planned' }],
      nextCursor: 'c2',
      hasMore: true,
    };
    const fetch = fakeFetch(() => json(page));
    const tty = await runCli(['keywords', 'list', '--website', WEBSITE_A], {
      fetch,
      env: { ...KEY, NO_COLOR: '1' },
      io: makeIo({ tty: true }),
    });
    expect(tty.out).not.toContain('\u001b[');
    expect(tty.out).toMatch(/^ID\s+KEYWORD\s+STATUS\nk1\s+shoes\s+planned\n$/);
    expect(tty.err).toContain('--cursor c2');
    const piped = await runCli(['keywords', 'list', '--website', WEBSITE_A], { fetch, env: KEY });
    expect(JSON.parse(piped.out)).toEqual(page);
  });
});

describe('--all pagination', () => {
  it('follows cursors and streams NDJSON', async () => {
    const pages: Record<string, unknown> = {
      '': { data: [{ id: 1 }, { id: 2 }], nextCursor: 'c2', hasMore: true },
      c2: { data: [{ id: 3 }], nextCursor: 'c3', hasMore: true },
      c3: { data: [{ id: 4 }], nextCursor: null, hasMore: false },
    };
    const fetch = fakeFetch((request) => json(pages[request.url.searchParams.get('cursor') ?? '']));
    const result = await runCli(
      ['keywords', 'list', '--website', WEBSITE_A, '--all', '--limit', '2'],
      { fetch, env: KEY },
    );
    expect(result.code).toBe(0);
    expect(
      result.out
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    expect(fetch.requests.map((request) => request.url.searchParams.get('cursor'))).toEqual([
      null,
      'c2',
      'c3',
    ]);
    expect(fetch.requests.every((request) => request.url.searchParams.get('limit') === '2')).toBe(
      true,
    );
  });

  it('follows nextCursor without hasMore and reads the items field', async () => {
    const pages: Record<string, unknown> = {
      '': { entries: [{ id: 'e1' }], nextCursor: 'c2' },
      c2: { entries: [{ id: 'e2' }, { id: 'e3' }], nextCursor: null },
    };
    const fetch = fakeFetch((request) => json(pages[request.url.searchParams.get('cursor') ?? '']));
    const result = await runCli(
      ['articles', 'sync-history', 'a1', '--website', WEBSITE_A, '--all'],
      { fetch, env: KEY },
    );
    expect(result.code, result.err).toBe(0);
    expect(
      result.out
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }]);
    expect(fetch.requests.map((request) => request.url.searchParams.get('cursor'))).toEqual([
      null,
      'c2',
    ]);
  });

  it('steps numbered pages until it has read the total', async () => {
    const logs = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({ id: from + index }));
    const pages: Record<string, unknown> = {
      '1': { logs: logs(1, 2), total: 5, page: 1, pageSize: 2 },
      '2': { logs: logs(3, 2), total: 5, page: 2, pageSize: 2 },
      '3': { logs: logs(5, 1), total: 5, page: 3, pageSize: 2 },
    };
    const fetch = fakeFetch((request) => json(pages[request.url.searchParams.get('page') ?? '']));
    const result = await runCli(
      ['publishing', 'webhook-deliveries', '--website', WEBSITE_A, '--all'],
      { fetch, env: KEY },
    );
    expect(result.code, result.err).toBe(0);
    expect(
      result.out
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).id),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(fetch.requests.map((request) => request.url.searchParams.get('page'))).toEqual([
      '1',
      '2',
      '3',
    ]);
  });

  it('starts numbered pages at --page and counts the pages before it', async () => {
    const pages: Record<string, unknown> = {
      '2': { logs: [{ id: 3 }, { id: 4 }], total: 5, page: 2, pageSize: 2 },
      '3': { logs: [{ id: 5 }], total: 5, page: 3, pageSize: 2 },
    };
    const fetch = fakeFetch((request) => json(pages[request.url.searchParams.get('page') ?? '']));
    const result = await runCli(
      ['publishing', 'webhook-deliveries', '--website', WEBSITE_A, '--all', '--page', '2'],
      { fetch, env: KEY },
    );
    expect(result.code, result.err).toBe(0);
    expect(fetch.requests.map((request) => request.url.searchParams.get('page'))).toEqual([
      '2',
      '3',
    ]);
  });

  it('stops numbered pages on an empty page', async () => {
    const fetch = fakeFetch(() => json({ logs: [], total: 9, page: 1, pageSize: 20 }));
    const result = await runCli(
      ['publishing', 'webhook-deliveries', '--website', WEBSITE_A, '--all'],
      { fetch, env: KEY },
    );
    expect(result.code, result.err).toBe(0);
    expect(fetch.requests).toHaveLength(1);
  });

  it('suggests the next page flag in a terminal', async () => {
    const fetch = fakeFetch(() =>
      json({ logs: [{ id: 1, status: 'SUCCESS' }], total: 3, page: 1, pageSize: 1 }),
    );
    const result = await runCli(['publishing', 'webhook-deliveries', '--website', WEBSITE_A], {
      fetch,
      env: { ...KEY, NO_COLOR: '1' },
      io: makeIo({ tty: true }),
    });
    expect(result.code, result.err).toBe(0);
    expect(result.err).toContain('Add --all, or --page 2');
  });

  it('refuses --all on a command without pages', async () => {
    const result = await runCli(['keywords', 'get', 'k1', '--all', '--website', WEBSITE_A], {
      env: KEY,
    });
    expect(result.code).toBe(ExitCode.usage);
  });
});

describe('retries', () => {
  it('retries 429 after Retry-After and reuses the idempotency key', async () => {
    let n = 0;
    const fetch = api({
      extra: (request) => {
        if (request.method !== 'POST') return undefined;
        n++;
        if (n === 1)
          return json({ code: 'rate_limited', title: 'Too many', status: 429 }, 429, {
            'retry-after': '2',
          });
        if (n === 2)
          return json({ code: 'provider_unavailable', title: 'Down', status: 503 }, 503, {
            'retry-after': '1',
          });
        return json({ id: 'k9' }, 201);
      },
    });
    const sleep = vi.fn(async () => {});
    const result = await runCli(['keywords', 'create', '--keyword', 'x', '--website', WEBSITE_A], {
      fetch,
      env: KEY,
      sleep,
    });
    expect(result.code, result.err).toBe(0);
    expect(sleep.mock.calls).toEqual([[2000], [1000]]);
    const keys = calls(fetch, 'POST', '/keywords').map((request) =>
      request.headers.get('idempotency-key'),
    );
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it('stops after 3 tries', async () => {
    const fetch = fakeFetch(() =>
      json({ code: 'rate_limited', title: 'Too many', status: 429 }, 429, { 'retry-after': '1' }),
    );
    const result = await runCli(['keywords', 'get', 'k1', '--website', WEBSITE_A], {
      fetch,
      env: KEY,
    });
    expect(result.code).toBe(ExitCode.rateLimit);
    expect(fetch.requests).toHaveLength(3);
  });

  it('does not wait for a Retry-After longer than the cap', async () => {
    const fetch = fakeFetch(() =>
      json({ code: 'daily_budget_exceeded', title: 'Budget', status: 429 }, 429, {
        'retry-after': '36000',
      }),
    );
    const result = await runCli(['keywords', 'get', 'k1', '--website', WEBSITE_A], {
      fetch,
      env: KEY,
    });
    expect(result.code).toBe(ExitCode.rateLimit);
    expect(fetch.requests).toHaveLength(1);
    expect(result.err).toContain('Retry after 36000 seconds.');
  });

  it('retries network errors on idempotent requests only', async () => {
    let n = 0;
    const flaky = fakeFetch(() => {
      n++;
      if (n < 3) throw new TypeError('fetch failed');
      return json({ id: 'k1' });
    });
    const ok = await runCli(['keywords', 'get', 'k1', '--website', WEBSITE_A], {
      fetch: flaky,
      env: KEY,
    });
    expect(ok.code).toBe(0);
    expect(flaky.requests).toHaveLength(3);

    const down = fakeFetch((request) => {
      if (request.url.pathname === '/v1/me') return json(meBody());
      throw new TypeError('fetch failed');
    });
    const failed = await runCli(['api', 'POST', '/v1/x', '--idempotency-key', 'k'], {
      fetch: down,
      env: KEY,
    });
    expect(failed.code).toBe(ExitCode.generic);
    const posts = calls(down, 'POST', '/v1/x');
    expect(posts).toHaveLength(3);
    expect(new Set(posts.map((request) => request.headers.get('idempotency-key')))).toEqual(
      new Set(['k']),
    );
  });
});

describe('api command', () => {
  it('fills {websiteId}, sends query values, and applies auth', async () => {
    const fetch = api({
      me: meBody({ websites: 1 }),
      extra: (request) =>
        request.url.pathname.endsWith('/ideas') ? json({ ok: true }) : undefined,
    });
    const result = await runCli(
      ['api', 'GET', '/v1/websites/{websiteId}/ideas', '-q', 'intent=commercial', '-q', 'q=a,b'],
      { fetch, env: KEY },
    );
    expect(result.code, result.err).toBe(0);
    const request = fetch.requests.at(-1)!;
    expect(request.url.pathname).toBe(`/v1/websites/${WEBSITE_A}/ideas`);
    expect(request.url.searchParams.get('q')).toBe('a,b');
    expect(request.headers.get('authorization')).toBe(`Bearer ${KEY.ARANX_API_KEY}`);
  });

  it('refuses an Authorization header on the command line', async () => {
    const result = await runCli(['api', 'GET', '/v1/me', '-H', 'Authorization: Bearer x'], {
      env: KEY,
    });
    expect(result.code).toBe(ExitCode.usage);
  });
});

describe('help and completion', () => {
  it('lists every generated group in the root help', async () => {
    const result = await runCli(['--help']);
    expect(result.code).toBe(0);
    for (const group of new Set(commands.map((command) => command.group)))
      expect(result.out).toContain(`  ${group} `);
  });

  it('prints completion scripts', async () => {
    for (const shell of ['bash', 'zsh', 'fish']) {
      const result = await runCli(['completion', shell]);
      expect(result.code).toBe(0);
      expect(result.out).toContain('keywords');
    }
  });

  it('suggests a close command name', async () => {
    const result = await runCli(['keyword', 'list']);
    expect(result.code).toBe(ExitCode.usage);
    expect(result.err).toContain('Did you mean "aranx keywords"?');
  });
});

describe('whoami', () => {
  it('shows the organization name from /v1/me, not an owner email or an ID', async () => {
    const me = meBody();
    me.websites[1]!.organizationName = 'owner@example.com';
    const named = await runCli(['whoami'], {
      fetch: api({ me }),
      env: { ...KEY, NO_COLOR: '1' },
      io: makeIo({ tty: true }),
    });
    expect(named.code, named.err).toBe(0);
    expect(named.out).toMatch(/^organization\s+Example$/m);
    expect(named.out).not.toContain('owner@example.com');

    const unnamed = { ...me, organization: { id: 'org_1', companyName: null } };
    const result = await runCli(['whoami'], {
      fetch: api({ me: unnamed as unknown as ReturnType<typeof meBody> }),
      env: { ...KEY, NO_COLOR: '1' },
      io: makeIo({ tty: true }),
    });
    expect(result.out).toMatch(/^organization\s+-$/m);
    expect(result.out).not.toContain('org_1');
  });
});

describe('logout', () => {
  const key = KEY.ARANX_API_KEY;
  const readConfig = async (dir: string) =>
    JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')) as {
      profiles: Record<string, unknown>;
    };

  it('removes the credentials and the profile entry that only held the login', async () => {
    const login = await runCli(
      ['login', '--with-token', '--profile', 'dev', '--api-url', 'https://api.dev.example.test'],
      { fetch: api(), io: makeIo({ stdin: key }) },
    );
    expect(login.code, login.err).toBe(0);
    expect((await readConfig(login.configDir)).profiles.dev).toEqual({
      apiUrl: 'https://api.dev.example.test',
    });

    const logout = await runCli(['logout', '--profile', 'dev'], { configDir: login.configDir });
    expect(logout.code, logout.err).toBe(0);
    expect((await readConfig(login.configDir)).profiles).toEqual({});
    expect((await stat(join(login.configDir, 'config.json'))).mode & 0o777).toBe(0o600);
    await expect(stat(join(login.configDir, 'credentials', 'dev.json'))).rejects.toThrow();
  });

  it('keeps a profile entry that also holds a default website', async () => {
    const login = await runCli(
      ['login', '--with-token', '--api-url', 'https://api.dev.example.test'],
      { fetch: api(), io: makeIo({ stdin: key }) },
    );
    expect(login.code, login.err).toBe(0);
    await runCli(['websites', 'use', WEBSITE_A, '--api-url', 'https://api.dev.example.test'], {
      configDir: login.configDir,
      fetch: api(),
    });
    await runCli(['logout'], { configDir: login.configDir });
    expect((await readConfig(login.configDir)).profiles.default).toMatchObject({
      apiUrl: 'https://api.dev.example.test',
      website: { id: WEBSITE_A },
    });
    await expect(stat(join(login.configDir, 'credentials', 'default.json'))).rejects.toThrow();
  });
});

describe('website commands', () => {
  it('takes the website as the argument of `websites get`', async () => {
    const fetch = api({
      extra: (request) =>
        request.url.pathname === `/v1/websites/${WEBSITE_A}` ? json({ id: WEBSITE_A }) : undefined,
    });
    const result = await runCli(['websites', 'get', 'shop-a.com'], { fetch, env: KEY });
    expect(result.code, result.err).toBe(0);
    expect(fetch.requests.at(-1)!.url.pathname).toBe(`/v1/websites/${WEBSITE_A}`);
  });
});
