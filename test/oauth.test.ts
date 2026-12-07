import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveCredentials } from '../src/core/auth.ts';
import { AuthError, ExitCode } from '../src/core/errors.ts';
import {
  CIMD_CLIENT_ID,
  OAuthError,
  oauthLogin,
  REGISTERED_REDIRECT_URI,
  refreshCredential,
  revokeCredential,
} from '../src/core/oauth.ts';
import type { OAuthCredential } from '../src/core/store.ts';
import { makeIo, meBody, runCli, tempDir, testContext } from './helpers.ts';

interface FakeServer {
  base: string;
  server: Server;
  clients: Set<string>;
  registrations: number;
  refreshCalls: number;
  reuseDetected: number;
  revoked: string[];
  authorizeParams: URLSearchParams[];
  tokenForms: URLSearchParams[];
  access: Map<string, { grant: number }>;
  refresh: Map<string, { client: string; grant: number; used: boolean }>;
  grants: Map<number, { revoked: boolean }>;
  /** Next answer of the token endpoint, overriding the normal one once. */
  failNextToken?: { status: number; error: string };
  issuerOverride?: string;
  /** The metadata omits client_id_metadata_document_supported, as an older server does. */
  noCimd?: boolean;
  /** /oauth/authorize refuses metadata document client IDs. */
  refuseCimd?: boolean;
}

function body(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer(): Promise<FakeServer> {
  const codes = new Map<
    string,
    { client: string; redirect: string; challenge: string; scope: string; resource: string }
  >();
  let counter = 0;
  const state: FakeServer = {
    base: '',
    server: undefined as unknown as Server,
    clients: new Set(),
    registrations: 0,
    refreshCalls: 0,
    reuseDetected: 0,
    revoked: [],
    authorizeParams: [],
    tokenForms: [],
    access: new Map(),
    refresh: new Map(),
    grants: new Map(),
  };
  const known = (client: string) =>
    state.clients.has(client) || (!state.refuseCimd && client.startsWith('https://'));
  const send = (
    res: import('node:http').ServerResponse,
    status: number,
    payload: unknown,
    headers: Record<string, string> = {},
  ) => {
    res
      .writeHead(status, { 'content-type': 'application/json', ...headers })
      .end(JSON.stringify(payload));
  };
  const issue = (client: string, grant: number, scope: string) => {
    counter++;
    const access = `aranx_oat_access${counter}xxxxxx`;
    const refresh = `aranx_ort_refresh${counter}xxxxxx`;
    state.access.set(access, { grant });
    state.refresh.set(refresh, { client, grant, used: false });
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: refresh,
      scope,
    };
  };

  state.server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', state.base);
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return send(res, 200, {
        issuer: state.base,
        authorization_endpoint: `${state.base}/oauth/authorize`,
        token_endpoint: `${state.base}/oauth/token`,
        registration_endpoint: `${state.base}/oauth/register`,
        revocation_endpoint: `${state.base}/oauth/revoke`,
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        authorization_response_iss_parameter_supported: true,
        ...(!state.noCimd && { client_id_metadata_document_supported: true }),
      });
    }
    if (url.pathname === '/oauth/register' && req.method === 'POST') {
      const input = JSON.parse(await body(req));
      if (
        input.token_endpoint_auth_method !== 'none' ||
        !input.redirect_uris.includes('http://127.0.0.1/callback')
      ) {
        return send(res, 400, { error: 'invalid_client_metadata' });
      }
      state.registrations++;
      const id = `client_${state.registrations}`;
      state.clients.add(id);
      return send(res, 201, {
        client_id: id,
        redirect_uris: input.redirect_uris,
        token_endpoint_auth_method: 'none',
      });
    }
    if (url.pathname === '/oauth/authorize') {
      const p = url.searchParams;
      state.authorizeParams.push(p);
      const client = p.get('client_id') ?? '';
      const redirect = p.get('redirect_uri') ?? '';
      if (!known(client)) return res.writeHead(400).end('Unknown client');
      if (!/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(redirect))
        return res.writeHead(400).end('bad redirect');
      if (p.get('code_challenge_method') !== 'S256') return res.writeHead(400).end('S256 only');
      counter++;
      const code = `code${counter}`;
      codes.set(code, {
        client,
        redirect,
        challenge: p.get('code_challenge') ?? '',
        scope: p.get('scope') ?? '',
        resource: p.get('resource') ?? '',
      });
      const target = new URL(redirect);
      target.searchParams.set('code', code);
      target.searchParams.set('state', p.get('state') ?? '');
      target.searchParams.set('iss', state.issuerOverride ?? state.base);
      res.writeHead(302, { location: target.toString() }).end();
      return;
    }
    if (url.pathname === '/oauth/token' && req.method === 'POST') {
      const form = new URLSearchParams(await body(req));
      state.tokenForms.push(form);
      if (state.failNextToken && form.get('grant_type') === 'refresh_token') {
        const { status, error } = state.failNextToken;
        state.failNextToken = undefined;
        return send(res, status, { error });
      }
      const client = form.get('client_id') ?? '';
      if (!known(client)) return send(res, 400, { error: 'invalid_client' });
      if (form.get('grant_type') === 'authorization_code') {
        const entry = codes.get(form.get('code') ?? '');
        if (!entry) return send(res, 400, { error: 'invalid_grant' });
        codes.delete(form.get('code') ?? '');
        const challenge = createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url');
        if (
          challenge !== entry.challenge ||
          entry.redirect !== form.get('redirect_uri') ||
          entry.client !== client
        ) {
          return send(res, 400, { error: 'invalid_grant' });
        }
        if (entry.resource !== `${state.base}/v1`)
          return send(res, 400, { error: 'invalid_target' });
        const grant = state.grants.size + 1;
        state.grants.set(grant, { revoked: false });
        return send(res, 200, issue(client, grant, entry.scope));
      }
      if (form.get('grant_type') === 'refresh_token') {
        state.refreshCalls++;
        await sleep(40);
        const entry = state.refresh.get(form.get('refresh_token') ?? '');
        if (!entry || entry.client !== client || state.grants.get(entry.grant)?.revoked) {
          return send(res, 400, { error: 'invalid_grant' });
        }
        if (entry.used) {
          state.reuseDetected++;
          state.grants.get(entry.grant)!.revoked = true;
          return send(res, 400, { error: 'invalid_grant' });
        }
        entry.used = true;
        return send(res, 200, issue(client, entry.grant, 'aranx.read aranx.write'));
      }
      return send(res, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/oauth/revoke' && req.method === 'POST') {
      const form = new URLSearchParams(await body(req));
      const token = form.get('token') ?? '';
      state.revoked.push(token);
      const entry = state.refresh.get(token);
      if (entry) state.grants.get(entry.grant)!.revoked = true;
      return send(res, 200, {});
    }
    if (url.pathname === '/v1/me') {
      const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      const entry = state.access.get(token);
      if (!entry || state.grants.get(entry.grant)?.revoked) {
        return send(
          res,
          401,
          { code: 'invalid_token', title: 'Invalid token', status: 401 },
          { 'content-type': 'application/problem+json' },
        );
      }
      return send(res, 200, {
        ...meBody(),
        credential: { type: 'oauth', id: 'grant', access: 'write', websiteIds: null },
      });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => state.server.listen(0, '127.0.0.1', resolve));
  const address = state.server.address() as { port: number };
  state.base = `http://127.0.0.1:${address.port}`;
  return state;
}

/** A browser that consents at once: follows the authorize redirect to the loopback server. */
function browser(tamper?: (location: URL) => void) {
  return async (url: string) => {
    const answer = await fetch(url, { redirect: 'manual' });
    const location = answer.headers.get('location');
    if (!location) throw new Error(`authorize failed: ${answer.status} ${await answer.text()}`);
    const target = new URL(location);
    tamper?.(target);
    await fetch(target);
    return true;
  };
}

let server: FakeServer;
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => {
  server.server.closeAllConnections();
  await new Promise((resolve) => server.server.close(resolve));
});

async function ctxFor(
  options: { dir?: string; tamper?: (location: URL) => void; env?: Record<string, string> } = {},
) {
  return testContext({
    apiUrl: server.base,
    fetch: globalThis.fetch,
    configDir: options.dir ?? (await tempDir()),
    env: options.env ?? {},
    io: makeIo({ browser: browser(options.tamper) }),
  });
}

describe('OAuth login', () => {
  it('runs the code flow with PKCE, state, iss, and the /v1 resource', async () => {
    const ctx = await ctxFor();
    const credential = await oauthLogin(ctx);
    expect(server.registrations).toBe(0);
    const params = server.authorizeParams.at(-1)!;
    expect(params.get('client_id')).toBe(CIMD_CLIENT_ID);
    expect(params.get('resource')).toBe(`${server.base}/v1`);
    expect(params.get('scope')).toBe('aranx.read aranx.write');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get('state')!.length).toBeGreaterThanOrEqual(32);
    expect(params.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(server.tokenForms.at(-1)!.get('resource')).toBe(`${server.base}/v1`);

    expect(credential).toMatchObject({
      type: 'oauth',
      clientId: CIMD_CLIENT_ID,
      issuer: server.base,
    });
    const stored = await ctx.credentials.read('default');
    expect(stored).toEqual(credential);
    const file = await stat(ctx.credentials.fileFor('default'));
    expect(file.mode & 0o777).toBe(0o600);
    expect((await stat(ctx.credentials.dir)).mode & 0o777).toBe(0o700);
    expect(ctx.io.err()).toContain('Open this URL in a browser to log in');
  });

  it('asks for aranx.read only with readOnly', async () => {
    const ctx = await ctxFor();
    await oauthLogin(ctx, { readOnly: true });
    expect(server.authorizeParams.at(-1)!.get('scope')).toBe('aranx.read');
  });

  it('rejects a callback with the wrong state', async () => {
    const ctx = await ctxFor({
      tamper: (location) => location.searchParams.set('state', 'forged'),
    });
    await expect(oauthLogin(ctx)).rejects.toMatchObject({ error: 'invalid_state' });
    expect(await ctx.credentials.read('default')).toBeUndefined();
  });

  it('rejects a callback from another issuer', async () => {
    const ctx = await ctxFor({
      tamper: (location) => location.searchParams.set('iss', 'https://evil.example'),
    });
    await expect(oauthLogin(ctx)).rejects.toBeInstanceOf(OAuthError);
    expect(await ctx.credentials.read('default')).toBeUndefined();
  });

  it('registers again when the stored client is unknown (invalid_client)', async () => {
    server.noCimd = true;
    const ctx = await ctxFor();
    await ctx.clients.set(server.base, {
      clientId: 'deleted_client',
      registeredAt: 0,
      redirectUris: [],
    });
    const credential = await oauthLogin(ctx);
    expect(server.registrations).toBe(1);
    expect(credential.clientId).toBe('client_1');
    expect((await ctx.clients.get(server.base))?.clientId).toBe('client_1');
  });

  it('reuses a stored client that still works', async () => {
    server.noCimd = true;
    const dir = await tempDir();
    await oauthLogin(await ctxFor({ dir }));
    await oauthLogin(await ctxFor({ dir }));
    expect(server.registrations).toBe(1);
  });

  it('registers a client when the server does not list metadata document support', async () => {
    server.noCimd = true;
    const credential = await oauthLogin(await ctxFor());
    expect(server.registrations).toBe(1);
    expect(credential.clientId).toBe('client_1');
    expect(server.authorizeParams.every((p) => p.get('client_id') === 'client_1')).toBe(true);
  });

  it('falls back to registration when /oauth/authorize refuses the metadata document', async () => {
    server.refuseCimd = true;
    const ctx = await ctxFor();
    const credential = await oauthLogin(ctx);
    expect(server.registrations).toBe(1);
    expect(credential.clientId).toBe('client_1');
    expect(server.authorizeParams.map((p) => p.get('client_id'))).toEqual([
      CIMD_CLIENT_ID,
      'client_1',
    ]);
    expect(ctx.io.err()).not.toContain(CIMD_CLIENT_ID);
  });

  it('keeps the client of a login made by registration for refresh and revoke', async () => {
    server.noCimd = true;
    const dir = await tempDir();
    await oauthLogin(await ctxFor({ dir }));
    server.noCimd = false;
    const ctx = await ctxFor({ dir });
    const stored = (await ctx.credentials.read('default')) as OAuthCredential;
    await ctx.credentials.write('default', { ...stored, expiresAt: Date.now() - 1000 });
    const refreshed = await refreshCredential(ctx);
    expect(refreshed.clientId).toBe('client_1');
    expect(server.tokenForms.at(-1)!.get('client_id')).toBe('client_1');
    expect(await revokeCredential(ctx, refreshed)).toBe(true);
    expect(server.revoked).toEqual([refreshed.refreshToken]);
  });

  it('uses ARANX_OAUTH_CLIENT_ID without registration', async () => {
    const cimd = 'https://example.com/oauth/client.json';
    const ctx = await ctxFor({ env: { ARANX_OAUTH_CLIENT_ID: cimd } });
    const credential = await oauthLogin(ctx);
    expect(server.registrations).toBe(0);
    expect(credential.clientId).toBe(cimd);
    expect(server.authorizeParams.at(-1)!.get('client_id')).toBe(cimd);
  });

  it('logs in end to end through `aranx login`', async () => {
    const io = makeIo({ browser: browser() });
    const result = await runCli(['login', '--api-url', server.base], {
      io,
      fetch: globalThis.fetch,
    });
    expect(result.code, result.err).toBe(0);
    expect(result.err).toContain(
      'Logged in as person@example.com (oauth, write access, profile "default")',
    );
    expect(result.err + result.out).not.toMatch(/aranx_o[ar]t_/);

    const status = await runCli(['auth', 'status', '--json'], {
      configDir: result.configDir,
      fetch: globalThis.fetch,
    });
    const parsed = JSON.parse(status.out);
    expect(parsed).toMatchObject({
      type: 'oauth',
      loggedIn: true,
      apiUrl: server.base,
      scope: 'aranx.read aranx.write',
    });
    expect(status.out).not.toMatch(/aranx_o[ar]t_/);

    const logout = await runCli(['logout'], {
      configDir: result.configDir,
      fetch: globalThis.fetch,
    });
    expect(logout.code).toBe(0);
    expect(server.revoked).toHaveLength(1);
    expect(server.revoked[0]).toMatch(/^aranx_ort_/);
    // The login left only its API URL in config.json, so the profile entry goes too.
    const config = JSON.parse(await readFile(join(result.configDir, 'config.json'), 'utf8'));
    expect(config.profiles).toEqual({});
    expect((await stat(join(result.configDir, 'config.json'))).mode & 0o777).toBe(0o600);
    await expect(stat(join(result.configDir, 'credentials', 'default.json'))).rejects.toThrow();
    const after = await runCli(['whoami'], {
      configDir: result.configDir,
      fetch: globalThis.fetch,
    });
    expect(after.code).toBe(ExitCode.auth);
  });
});

describe('Client ID metadata document', () => {
  it('matches the client the CLI sends', async () => {
    const document = JSON.parse(
      await readFile(join(import.meta.dirname, '../docs/oauth-client-metadata.json'), 'utf8'),
    );
    expect(document).toMatchObject({
      client_id: CIMD_CLIENT_ID,
      client_name: 'Aranx CLI',
      redirect_uris: [REGISTERED_REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
    expect(new URL(document.logo_uri).protocol).toBe('https:');
  });
});

describe('OAuth refresh', () => {
  async function loggedIn(dir?: string) {
    const ctx = await ctxFor({ dir });
    await oauthLogin(ctx);
    return ctx;
  }

  async function expire(ctx: Awaited<ReturnType<typeof ctxFor>>) {
    const stored = (await ctx.credentials.read('default')) as OAuthCredential;
    await ctx.credentials.write('default', { ...stored, expiresAt: Date.now() - 1000 });
    return stored;
  }

  it('rotates the refresh token and stores the new pair before use', async () => {
    const ctx = await loggedIn();
    const before = await expire(ctx);
    const provider = await resolveCredentials(ctx);
    const token = await provider!.token();
    const after = (await ctx.credentials.read('default')) as OAuthCredential;
    expect(token).toBe(after.accessToken);
    expect(after.accessToken).not.toBe(before.accessToken);
    expect(after.refreshToken).not.toBe(before.refreshToken);
    expect(server.refresh.get(before.refreshToken)?.used).toBe(true);
    expect(after.expiresAt).toBeGreaterThan(Date.now());
  });

  it('serializes refreshes across processes with a lock file', async () => {
    const dir = await tempDir();
    await loggedIn(dir);
    const first = await ctxFor({ dir });
    await expire(first);
    // Five "processes" with their own context, all holding the expired token.
    const contexts = await Promise.all([1, 2, 3, 4, 5].map(() => ctxFor({ dir })));
    const results = await Promise.all(contexts.map((ctx) => refreshCredential(ctx)));
    expect(server.refreshCalls).toBe(1);
    expect(server.reuseDetected).toBe(0);
    expect(new Set(results.map((credential) => credential.accessToken)).size).toBe(1);
  });

  it('refreshes once after a 401 and retries the request', async () => {
    const ctx = await loggedIn();
    const stored = (await ctx.credentials.read('default')) as OAuthCredential;
    server.access.delete(stored.accessToken);
    const result = await runCli(['whoami', '--api-url', server.base], {
      configDir: ctx.configDir,
      fetch: globalThis.fetch,
    });
    expect(result.code, result.err).toBe(0);
    expect(server.refreshCalls).toBe(1);
  });

  it('asks for a new login on invalid_grant and deletes the credential', async () => {
    const ctx = await loggedIn();
    await expire(ctx);
    server.failNextToken = { status: 400, error: 'invalid_grant' };
    const error = await refreshCredential(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).hint).toContain('aranx login');
    expect(await ctx.credentials.read('default')).toBeUndefined();
  });

  it('forgets the client on invalid_client during refresh', async () => {
    const ctx = await loggedIn();
    await expire(ctx);
    server.failNextToken = { status: 400, error: 'invalid_client' };
    await expect(refreshCredential(ctx)).rejects.toBeInstanceOf(AuthError);
    expect(await ctx.clients.get(server.base)).toBeUndefined();
  });
});
