import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { USER_AGENT } from '../version.ts';
import { type Context, debugLog } from './context.ts';
import { AuthError, CliError, UsageError } from './errors.ts';
import { withFileLock } from './lock.ts';
import { redactUrl } from './redact.ts';
import type { OAuthCredential } from './store.ts';

export const CLIENT_NAME = 'Aranx CLI';
export const CLIENT_URI = 'https://github.com/aranx-ai/aranx-cli';
/**
 * The CLI's client ID metadata document (docs/oauth-client-metadata.json, served by GitHub
 * Pages). Its URL is the client_id, so the consent page can name the CLI without a registration.
 */
export const CIMD_CLIENT_ID = 'https://aranx-ai.github.io/aranx-cli/oauth-client-metadata.json';
/** Registered redirect URI. The server accepts any port on 127.0.0.1 for it (RFC 8252). */
export const REGISTERED_REDIRECT_URI = 'http://127.0.0.1/callback';
export const SCOPE_READ = 'aranx.read';
export const SCOPE_WRITE = 'aranx.write';
/** Refresh this long before the access token expires. */
export const EXPIRY_SKEW_MS = 60_000;
/** Grants end this long after the login, however often they refresh. */
export const GRANT_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

export interface AuthServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
  authorization_response_iss_parameter_supported?: boolean;
  client_id_metadata_document_supported?: boolean;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

/** An OAuth error answer (RFC 6749 section 5.2) or a failed callback. */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description?: string,
    readonly status?: number,
  ) {
    super(description ? `${error}: ${description}` : error);
    this.name = 'OAuthError';
  }
}

/** The resource indicator for the REST API (RFC 8707). Without it the token is for MCP only. */
export function resourceFor(apiUrl: string): string {
  return `${apiUrl.replace(/\/+$/, '')}/v1`;
}

function base64url(buffer: Buffer): string {
  return buffer.toString('base64url');
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function randomState(): string {
  return base64url(randomBytes(24));
}

async function fetchJson(
  ctx: Context,
  url: string,
  init: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const started = ctx.now();
  debugLog(ctx, `> ${init.method ?? 'GET'} ${redactUrl(url)}`);
  let response: Response;
  try {
    response = await ctx.fetch(url, {
      ...init,
      headers: { accept: 'application/json', 'user-agent': USER_AGENT, ...init.headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(ctx.retry.timeoutMs),
    });
  } catch (error) {
    const reason =
      error instanceof Error ? ((error.cause as Error)?.message ?? error.message) : String(error);
    throw new CliError(`Could not reach ${new URL(url).origin}: ${reason}`);
  }
  debugLog(ctx, `< ${response.status} in ${ctx.now() - started} ms`);
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    // keep the text
  }
  return { status: response.status, body };
}

function asOAuthError(status: number, body: unknown): OAuthError {
  if (body && typeof body === 'object' && 'error' in body) {
    const { error, error_description } = body as { error: unknown; error_description?: unknown };
    return new OAuthError(
      String(error),
      typeof error_description === 'string' ? error_description : undefined,
      status,
    );
  }
  return new OAuthError('server_error', `HTTP ${status}`, status);
}

/** Reads the authorization server metadata (RFC 8414) of the API host. */
export async function discover(ctx: Context): Promise<AuthServerMetadata> {
  const url = new URL('/.well-known/oauth-authorization-server', ctx.apiUrl).toString();
  const { status, body } = await fetchJson(ctx, url, { method: 'GET' });
  if (status !== 200 || !body || typeof body !== 'object') {
    throw new CliError(`OAuth discovery at ${url} answered ${status}.`);
  }
  const meta = body as AuthServerMetadata;
  for (const field of ['issuer', 'authorization_endpoint', 'token_endpoint'] as const) {
    if (typeof meta[field] !== 'string') {
      throw new CliError(`OAuth discovery at ${url} has no ${field}.`);
    }
  }
  if (
    meta.code_challenge_methods_supported &&
    !meta.code_challenge_methods_supported.includes('S256')
  ) {
    throw new CliError('The authorization server does not support PKCE with S256.');
  }
  return meta;
}

/** Posts a form to the token or revocation endpoint. Throws OAuthError on an error answer. */
export async function postForm(
  ctx: Context,
  endpoint: string,
  form: Record<string, string>,
): Promise<unknown> {
  const { status, body } = await fetchJson(ctx, endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  if (status < 200 || status >= 300) throw asOAuthError(status, body);
  return body;
}

function parseTokenResponse(body: unknown): TokenResponse {
  const tokens = body as TokenResponse;
  if (!tokens || typeof tokens.access_token !== 'string') {
    throw new CliError('The token endpoint answered without an access_token.');
  }
  if (typeof tokens.token_type !== 'string' || tokens.token_type.toLowerCase() !== 'bearer') {
    throw new CliError(
      `The token endpoint answered with token_type "${tokens.token_type}", not Bearer.`,
    );
  }
  return tokens;
}

/** Dynamic client registration (RFC 7591) of a public client with a loopback redirect. */
export async function registerClient(ctx: Context, meta: AuthServerMetadata): Promise<string> {
  if (!meta.registration_endpoint) {
    throw new CliError(
      'The authorization server has no registration endpoint.',
      undefined,
      'Set ARANX_OAUTH_CLIENT_ID to a client ID metadata document URL, or use ARANX_API_KEY.',
    );
  }
  const { status, body } = await fetchJson(ctx, meta.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: CLIENT_NAME,
      client_uri: CLIENT_URI,
      redirect_uris: [REGISTERED_REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  if (status !== 201 && status !== 200) {
    const error = asOAuthError(status, body);
    throw new CliError(`Client registration failed: ${error.message}`);
  }
  const clientId = (body as { client_id?: unknown }).client_id;
  if (typeof clientId !== 'string')
    throw new CliError('Client registration returned no client_id.');
  await ctx.clients.set(meta.issuer, {
    clientId,
    registeredAt: ctx.now(),
    redirectUris: [REGISTERED_REDIRECT_URI],
  });
  return clientId;
}

/**
 * Checks that the token endpoint still knows a client. The server deletes unused registered
 * clients after 30 days, and /oauth/authorize shows an unknown client as an error page that
 * never reaches the CLI. A code exchange with a made-up code fails with invalid_grant for a
 * known client and with invalid_client for an unknown one. It changes no server state.
 */
export async function clientIsKnown(
  ctx: Context,
  meta: AuthServerMetadata,
  clientId: string,
): Promise<boolean> {
  try {
    await postForm(ctx, meta.token_endpoint, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code: `probe-${randomState()}`,
      code_verifier: createPkce().verifier,
      redirect_uri: REGISTERED_REDIRECT_URI,
    });
    return true;
  } catch (error) {
    if (error instanceof OAuthError) return error.error !== 'invalid_client';
    throw error;
  }
}

export interface ClientChoice {
  clientId: string;
  kind: 'cimd' | 'dcr';
}

/**
 * Whether /oauth/authorize accepts a client: it redirects to the consent page, or answers an
 * error page that never reaches the CLI (a refused metadata document, an unknown client). The
 * CLI asks before it opens the browser, so a refused client can fall back to registration.
 */
export async function authorizeAccepts(ctx: Context, url: string): Promise<boolean> {
  const { status } = await fetchJson(ctx, url, { method: 'GET' });
  if (status >= 300 && status < 400) return true;
  debugLog(ctx, `the authorization endpoint refused the client (HTTP ${status})`);
  return false;
}

/**
 * ARANX_OAUTH_CLIENT_ID, else the CLI's metadata document when the server supports them and
 * accepts it, else a stored registration that still works, else a new one.
 */
export async function chooseClient(
  ctx: Context,
  meta: AuthServerMetadata,
  options: { forceNew?: boolean; authorizeUrl?: (clientId: string) => string } = {},
): Promise<ClientChoice> {
  const override = ctx.env.ARANX_OAUTH_CLIENT_ID;
  if (override) {
    let url: URL;
    try {
      url = new URL(override);
    } catch {
      throw new UsageError('ARANX_OAUTH_CLIENT_ID must be an https URL.');
    }
    if (url.protocol !== 'https:')
      throw new UsageError('ARANX_OAUTH_CLIENT_ID must be an https URL.');
    if (meta.client_id_metadata_document_supported === false) {
      throw new CliError('The authorization server does not accept client ID metadata documents.');
    }
    return { clientId: override, kind: 'cimd' };
  }
  if (
    !options.forceNew &&
    meta.client_id_metadata_document_supported === true &&
    (!options.authorizeUrl || (await authorizeAccepts(ctx, options.authorizeUrl(CIMD_CLIENT_ID))))
  ) {
    return { clientId: CIMD_CLIENT_ID, kind: 'cimd' };
  }
  const stored = options.forceNew ? undefined : await ctx.clients.get(meta.issuer);
  if (stored) {
    if (await clientIsKnown(ctx, meta, stored.clientId)) {
      return { clientId: stored.clientId, kind: 'dcr' };
    }
    debugLog(ctx, 'the stored OAuth client is unknown to the server; registering a new one');
    await ctx.clients.set(meta.issuer, undefined);
  }
  return { clientId: await registerClient(ctx, meta), kind: 'dcr' };
}

export function buildAuthorizeUrl(
  meta: AuthServerMetadata,
  input: {
    clientId: string;
    redirectUri: string;
    challenge: string;
    state: string;
    scope: string;
    resource: string;
  },
): string {
  const url = new URL(meta.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', input.state);
  url.searchParams.set('scope', input.scope);
  url.searchParams.set('resource', input.resource);
  return url.toString();
}

const PAGE_STYLE =
  'font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5';

function callbackPage(title: string, message: string): string {
  const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="${PAGE_STYLE}"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`;
}

export interface LoopbackServer {
  redirectUri: string;
  /** Resolves with the authorization code, or rejects with OAuthError. */
  code: Promise<string>;
  close(): Promise<void>;
}

/**
 * Listens on 127.0.0.1 on a free port for the authorization response. Checks `state`, and
 * `iss` when the server sends it (RFC 9207), before it accepts a code.
 */
export async function startLoopback(options: {
  state: string;
  issuer: string;
  requireIss: boolean;
  timeoutMs?: number;
}): Promise<LoopbackServer> {
  let settle!: { resolve: (code: string) => void; reject: (error: Error) => void };
  const code = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  code.catch(() => {});
  let done = false;
  const finish = (error: Error | null, value?: string) => {
    if (done) return;
    done = true;
    if (error) settle.reject(error);
    else settle.resolve(value!);
  };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/callback') {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    const reply = (status: number, title: string, message: string) => {
      res
        .writeHead(status, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        })
        .end(callbackPage(title, message));
    };
    const params = url.searchParams;
    if (done) {
      reply(400, 'Login already handled', 'Return to the terminal.');
      return;
    }
    if (params.get('state') !== options.state) {
      reply(400, 'Login failed', 'The state does not match. Run aranx login again.');
      finish(new OAuthError('invalid_state', 'The callback state does not match this login.'));
      return;
    }
    const iss = params.get('iss');
    if ((iss !== null || options.requireIss) && iss !== options.issuer) {
      reply(400, 'Login failed', 'The issuer does not match. Run aranx login again.');
      finish(
        new OAuthError(
          'invalid_issuer',
          `The callback came from issuer "${iss ?? '(none)'}", expected ${options.issuer}.`,
        ),
      );
      return;
    }
    const error = params.get('error');
    if (error) {
      reply(400, 'Login failed', params.get('error_description') ?? error);
      finish(new OAuthError(error, params.get('error_description') ?? undefined));
      return;
    }
    const value = params.get('code');
    if (!value) {
      reply(400, 'Login failed', 'The callback has no code.');
      finish(new OAuthError('invalid_request', 'The callback has no code.'));
      return;
    }
    reply(200, 'Aranx CLI is logged in', 'You can close this tab and return to the terminal.');
    finish(null, value);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new CliError('Could not start the login server.');

  const timer = setTimeout(
    () => finish(new OAuthError('timeout', 'No answer from the browser within 5 minutes.')),
    options.timeoutMs ?? 5 * 60_000,
  );
  timer.unref();

  return {
    redirectUri: `http://127.0.0.1:${address.port}/callback`,
    code,
    close: () =>
      new Promise<void>((resolve) => {
        clearTimeout(timer);
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export interface LoginOptions {
  readOnly?: boolean;
  noBrowser?: boolean;
  timeoutMs?: number;
}

/** Runs the authorization code flow with PKCE and stores the tokens for ctx.profile. */
export async function oauthLogin(
  ctx: Context,
  options: LoginOptions = {},
): Promise<OAuthCredential> {
  const meta = await discover(ctx);
  const scope = options.readOnly ? SCOPE_READ : `${SCOPE_READ} ${SCOPE_WRITE}`;
  const resource = resourceFor(ctx.apiUrl);

  for (let attempt = 0; ; attempt++) {
    const pkce = createPkce();
    const state = randomState();
    const loopback = await startLoopback({
      state,
      issuer: meta.issuer,
      requireIss: meta.authorization_response_iss_parameter_supported === true,
      timeoutMs: options.timeoutMs,
    });
    const authorizeUrl = (clientId: string) =>
      buildAuthorizeUrl(meta, {
        clientId,
        redirectUri: loopback.redirectUri,
        challenge: pkce.challenge,
        state,
        scope,
        resource,
      });
    let client: ClientChoice;
    let code: string;
    try {
      client = await chooseClient(ctx, meta, { forceNew: attempt > 0, authorizeUrl });
      const url = authorizeUrl(client.clientId);
      ctx.io.stderr.write(`Open this URL in a browser to log in:\n\n  ${url}\n\n`);
      if (!options.noBrowser) {
        const opened = await ctx.io.openBrowser(url);
        if (!opened) ctx.io.stderr.write('Could not open a browser. Open the URL above.\n');
      }
      ctx.io.stderr.write('Waiting for the browser...\n');
      code = await loopback.code;
    } finally {
      await loopback.close();
    }

    let tokens: TokenResponse;
    try {
      tokens = parseTokenResponse(
        await postForm(ctx, meta.token_endpoint, {
          grant_type: 'authorization_code',
          client_id: client.clientId,
          code,
          redirect_uri: loopback.redirectUri,
          code_verifier: pkce.verifier,
          resource,
        }),
      );
    } catch (error) {
      if (
        error instanceof OAuthError &&
        error.error === 'invalid_client' &&
        client.kind === 'dcr' &&
        attempt === 0
      ) {
        ctx.io.stderr.write(
          'The registered client is gone. Registering a new one and starting again.\n',
        );
        await ctx.clients.set(meta.issuer, undefined);
        continue;
      }
      throw error;
    }
    if (!tokens.refresh_token) {
      throw new CliError('The token endpoint answered without a refresh_token.');
    }

    const now = ctx.now();
    const credential: OAuthCredential = {
      type: 'oauth',
      apiUrl: ctx.apiUrl,
      issuer: meta.issuer,
      clientId: client.clientId,
      tokenEndpoint: meta.token_endpoint,
      revocationEndpoint: meta.revocation_endpoint,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: now + (tokens.expires_in ?? 3600) * 1000,
      scope: tokens.scope ?? scope,
      grantedAt: now,
    };
    await ctx.credentials.write(ctx.profile, credential);
    return credential;
  }
}

/**
 * Refreshes the stored tokens of a profile. Refresh tokens rotate on every use and reusing an
 * old one revokes the grant, so this runs under a lock file, rereads the file first (another
 * process may have refreshed already), and writes the new pair before anything uses it.
 *
 * `staleAccessToken`: the token a 401 rejected. When the stored token differs, another process
 * has refreshed and the stored one is returned without a new refresh.
 */
export async function refreshCredential(
  ctx: Context,
  options: { force?: boolean; staleAccessToken?: string } = {},
): Promise<OAuthCredential> {
  return withFileLock(ctx.credentials.lockFor(ctx.profile), async () => {
    const current = await ctx.credentials.read(ctx.profile);
    if (current?.type !== 'oauth') {
      throw new AuthError('You are not logged in.', 'Run `aranx login`.');
    }
    const fresh = current.expiresAt - EXPIRY_SKEW_MS > ctx.now();
    if (!options.force && fresh) return current;
    if (
      options.force &&
      options.staleAccessToken &&
      current.accessToken !== options.staleAccessToken
    ) {
      return current;
    }

    let tokens: TokenResponse;
    try {
      tokens = parseTokenResponse(
        await postForm(ctx, current.tokenEndpoint, {
          grant_type: 'refresh_token',
          client_id: current.clientId,
          refresh_token: current.refreshToken,
          resource: resourceFor(current.apiUrl),
        }),
      );
    } catch (error) {
      if (
        error instanceof OAuthError &&
        (error.error === 'invalid_grant' || error.error === 'invalid_client')
      ) {
        await ctx.credentials.remove(ctx.profile);
        if (error.error === 'invalid_client') await ctx.clients.set(current.issuer, undefined);
        throw new AuthError(
          'Your login has ended (expired, revoked, or replaced).',
          'Run `aranx login` to log in again.',
        );
      }
      throw error;
    }

    const next: OAuthCredential = {
      ...current,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? current.refreshToken,
      expiresAt: ctx.now() + (tokens.expires_in ?? 3600) * 1000,
      scope: tokens.scope ?? current.scope,
    };
    await ctx.credentials.write(ctx.profile, next);
    debugLog(ctx, 'refreshed the OAuth access token');
    return next;
  });
}

/** Revokes the refresh token (RFC 7009), which ends the grant. */
export async function revokeCredential(
  ctx: Context,
  credential: OAuthCredential,
): Promise<boolean> {
  if (!credential.revocationEndpoint) return false;
  await postForm(ctx, credential.revocationEndpoint, {
    token: credential.refreshToken,
    token_type_hint: 'refresh_token',
    client_id: credential.clientId,
  });
  return true;
}
