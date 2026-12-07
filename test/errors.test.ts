import { describe, expect, it } from 'vitest';
import { ApiError, CliError, ExitCode, exitCodeFor } from '../src/core/errors.ts';
import { redactHeaders, redactText, redactUrl } from '../src/core/redact.ts';
import { reportError } from '../src/core/report.ts';
import { commands } from '../src/generated/commands.ts';
import { fakeFetch, json, makeIo, runCli, WEBSITE_A } from './helpers.ts';

const KEY = `aranx_user_${'test'}key000000`;

describe('exit codes', () => {
  it('maps statuses and problem codes', () => {
    expect(exitCodeFor(400)).toBe(ExitCode.usage);
    expect(exitCodeFor(422, 'invalid_input')).toBe(ExitCode.usage);
    expect(exitCodeFor(401, 'invalid_key')).toBe(ExitCode.auth);
    expect(exitCodeFor(403, 'key_read_only')).toBe(ExitCode.permission);
    expect(exitCodeFor(404)).toBe(ExitCode.notFound);
    expect(exitCodeFor(409, 'keyword_exists')).toBe(ExitCode.conflict);
    expect(exitCodeFor(412)).toBe(ExitCode.conflict);
    expect(exitCodeFor(428)).toBe(ExitCode.conflict);
    expect(exitCodeFor(429, 'rate_limited')).toBe(ExitCode.rateLimit);
    expect(exitCodeFor(429, 'daily_budget_exceeded')).toBe(ExitCode.rateLimit);
    expect(exitCodeFor(402, 'subscription_required')).toBe(ExitCode.paymentRequired);
    expect(exitCodeFor(503, 'provider_unavailable')).toBe(ExitCode.generic);
    expect(exitCodeFor(500)).toBe(ExitCode.generic);
  });
});

describe('reportError', () => {
  const ctx = (jsonFlag = false) => ({ io: makeIo(), color: false, jsonFlag, debug: false });

  it('prints code, title, detail, errors, hint, and request ID', () => {
    const c = ctx();
    const code = reportError(
      c,
      new ApiError(422, {
        code: 'invalid_input',
        title: 'Invalid input',
        detail: 'The body has 1 problem.',
        hint: 'Fix the field.',
        requestId: 'req_123',
        errors: [{ path: 'keyword', message: 'Required' }],
      }),
    );
    expect(code).toBe(ExitCode.usage);
    expect(c.io.err()).toBe(
      'Error: Invalid input (invalid_input, 422)\n  The body has 1 problem.\n  - keyword: Required\nHint: Fix the field.\nRequest ID: req_123\n',
    );
  });

  it('explains 428 and 412 in CLI terms', () => {
    const c = ctx();
    reportError(
      c,
      new ApiError(428, { code: 'precondition_required', title: 'Precondition required' }),
      { commandHint: 'aranx keywords get' },
    );
    expect(c.io.err()).toContain('This change needs --if-match <etag>');
    expect(c.io.err()).toContain('aranx keywords get');
    const d = ctx();
    reportError(
      d,
      new ApiError(412, { code: 'precondition_failed', title: 'Stale', etag: '"v2"' }),
    );
    expect(d.io.err()).toContain('Its current ETag is "v2"');
  });

  it('gives a CLI hint for key_read_only and hides the operation name', async () => {
    const fetch = fakeFetch(() =>
      json(
        {
          code: 'key_read_only',
          title: 'Key is read-only',
          status: 403,
          detail: 'articles.cmsVersion.get changes data, and this connection can only read',
          hint: 'Use a key with write access, or connect the app again with read and write.',
          requestId: 'r',
        },
        403,
      ),
    );
    const result = await runCli(['articles', 'cms-version', 'a1', '--website', WEBSITE_A], {
      fetch,
      env: { ARANX_API_KEY: KEY },
    });
    expect(result.code).toBe(ExitCode.permission);
    expect(result.err).not.toContain('articles.cmsVersion.get');
    expect(result.err).not.toContain('connect the app again');
    expect(result.err).toContain('This request needs write access');
    expect(result.err).toContain('`aranx login` and choose read and write');
  });

  it('names CLI commands instead of operation and MCP tool names', () => {
    const c = ctx();
    reportError(
      c,
      new ApiError(429, {
        code: 'rate_limited',
        title: 'Too many requests',
        detail: 'Too many paid operations. Wait a minute, then retry public.ideas.search.',
        hint: 'Call list_keyword_ideas instead, it is free.',
      }),
      { commands },
    );
    expect(c.io.err()).toContain('then retry `aranx ideas search`.');
    expect(c.io.err()).toContain('Run `aranx ideas list` instead');
    const d = ctx();
    reportError(
      d,
      new ApiError(403, {
        code: 'organization_admin_required',
        detail: 'unknown.operation.name needs an organization admin',
      }),
      { commands },
    );
    expect(d.io.err()).toContain('This command needs an organization admin');
  });

  it('drops the server hint of a 401 for the CLI one', () => {
    const c = ctx();
    reportError(
      c,
      new ApiError(401, {
        code: 'unauthorized',
        title: 'Unauthorized',
        hint: 'Send Authorization: Bearer <key> with a personal key.',
      }),
    );
    expect(c.io.err()).not.toContain('Send Authorization');
    expect(c.io.err()).toContain('Run `aranx login`');
  });

  it('prints JSON errors with --json', () => {
    const c = ctx(true);
    reportError(c, new CliError('Nope', ExitCode.permission, 'Ask'));
    expect(JSON.parse(c.io.err())).toEqual({
      error: { message: 'Nope', hint: 'Ask', exitCode: 4 },
    });
  });

  it('gives exit code 3 for an unauthenticated whoami', async () => {
    const result = await runCli(['whoami']);
    expect(result.code).toBe(ExitCode.auth);
    expect(result.err).toContain('You are not logged in.');
  });

  it('maps API answers to exit codes end to end', async () => {
    const cases: Array<[number, string, number]> = [
      [402, 'subscription_required', 8],
      [404, 'not_found', 5],
      [409, 'keyword_exists', 6],
      [429, 'daily_budget_exceeded', 7],
    ];
    for (const [status, code, exit] of cases) {
      const fetch = fakeFetch(() =>
        json({ code, title: code, status, detail: 'x', requestId: 'r' }, status),
      );
      const result = await runCli(['keywords', 'get', 'k1', '--website', WEBSITE_A], {
        fetch,
        env: { ARANX_API_KEY: 'aranx_user_testkey000000' },
      });
      expect(result.code).toBe(exit);
      expect(result.err).toContain(`(${code}, ${status})`);
    }
  });
});

describe('redaction', () => {
  it('redacts Authorization and token-like text', () => {
    expect(
      redactHeaders({ Authorization: 'Bearer aranx_oat_abcdef123456', 'Idempotency-Key': 'k' }),
    ).toEqual({
      authorization: 'Bearer [redacted]',
      'idempotency-key': 'k',
    });
    expect(redactText('token aranx_ort_abcdef123456 and aranx_user_zzzzzzzzzz')).toBe(
      'token aranx_ort_[redacted] and aranx_user_[redacted]',
    );
    expect(redactUrl('http://127.0.0.1:5/callback?code=secret&state=s')).toBe(
      'http://127.0.0.1:5/callback?code=%5Bredacted%5D&state=s',
    );
  });

  it('never prints the key in --debug output', async () => {
    const key = 'aranx_user_supersecretvalue123';
    const fetch = fakeFetch(() => json({ id: 'k1', keyword: 'shoes' }));
    const result = await runCli(['keywords', 'get', 'k1', '--website', WEBSITE_A, '--debug'], {
      fetch,
      env: { ARANX_API_KEY: key },
    });
    expect(result.code).toBe(0);
    expect(fetch.requests[0]!.headers.get('authorization')).toBe(`Bearer ${key}`);
    expect(result.err).toContain('"authorization":"Bearer [redacted]"');
    expect(result.err).toMatch(/< 200 in \d+ ms/);
    expect(result.err + result.out).not.toContain('supersecret');
  });
});
