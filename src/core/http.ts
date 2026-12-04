import {
  type CursorPagination,
  DEFAULT_CURSOR_PAGINATION,
  type PagePagination,
  type Pagination,
} from '../types.ts';
import { USER_AGENT } from '../version.ts';
import { type Context, debugLog } from './context.ts';
import { ApiError, AuthError, CliError, type Problem } from './errors.ts';
import { redactHeaders, redactUrl } from './redact.ts';

export type QueryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | Array<string | number | boolean>;

export interface RequestOptions {
  method: string;
  /** Path starting with "/", may include a query string. */
  path: string;
  query?: Record<string, QueryValue>;
  headers?: Record<string, string>;
  /** A JSON body. */
  body?: unknown;
  /** Sent as Idempotency-Key; the same key goes with every retry of this request. */
  idempotencyKey?: string;
  /** Send credentials (default true). */
  auth?: boolean;
}

export interface ApiResponse<T = unknown> {
  status: number;
  headers: Headers;
  data: T;
  text: string;
}

/** How the client gets a bearer token. */
export interface CredentialProvider {
  source: 'env' | 'stored';
  type: 'api-key' | 'oauth';
  /** A token that is valid now, refreshed first when needed. */
  token(): Promise<string>;
  /** Called once after a 401. Returns true when a new token is ready to retry with. */
  onUnauthorized?(): Promise<boolean>;
}

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']);

/** Seconds from a Retry-After header (delta-seconds or an HTTP date). */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

export function buildUrl(base: string, path: string, query?: Record<string, QueryValue>): string {
  const url = new URL(base.replace(/\/+$/, '') + (path.startsWith('/') ? path : `/${path}`));
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, String(item));
    } else {
      url.searchParams.append(key, value === null ? 'null' : String(value));
    }
  }
  return url.toString();
}

function isJson(contentType: string | null): boolean {
  return !!contentType && /[/+]json\b/i.test(contentType);
}

async function readBody(response: Response): Promise<{ text: string; data: unknown }> {
  const text = await response.text();
  if (text && isJson(response.headers.get('content-type'))) {
    try {
      return { text, data: JSON.parse(text) };
    } catch {
      return { text, data: text };
    }
  }
  return { text, data: text };
}

function toProblem(status: number, statusText: string, data: unknown, text: string): Problem {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const problem = data as Problem & { error?: string; error_description?: string };
    if (problem.error && !problem.code) {
      return {
        code: problem.error,
        title: problem.error,
        detail: problem.error_description,
        status,
      };
    }
    return { ...problem, status: problem.status ?? status };
  }
  return { status, title: statusText || `HTTP ${status}`, detail: text.slice(0, 300) || undefined };
}

export class ApiClient {
  constructor(
    private readonly ctx: Context,
    private readonly credentials?: CredentialProvider,
  ) {}

  get hasCredentials(): boolean {
    return this.credentials !== undefined;
  }

  get credentialInfo(): Pick<CredentialProvider, 'source' | 'type'> | undefined {
    return this.credentials
      ? { source: this.credentials.source, type: this.credentials.type }
      : undefined;
  }

  /** The current bearer token, for cache keys only. Never print it. */
  async currentToken(): Promise<string | undefined> {
    return this.credentials?.token();
  }

  async request<T = unknown>(options: RequestOptions): Promise<ApiResponse<T>> {
    const { ctx } = this;
    const method = options.method.toUpperCase();
    const url = buildUrl(ctx.apiUrl, options.path, options.query);
    const useAuth = options.auth !== false;
    if (useAuth && !this.credentials) {
      throw new AuthError(
        'You are not logged in.',
        'Run `aranx login`, or set ARANX_API_KEY for scripts and CI.',
      );
    }
    const retriable = IDEMPOTENT_METHODS.has(method) || options.idempotencyKey !== undefined;
    let attempt = 0;
    let refreshed = false;

    for (;;) {
      attempt++;
      const headers: Record<string, string> = {
        accept: 'application/json, application/problem+json',
        'user-agent': USER_AGENT,
        ...options.headers,
      };
      if (options.body !== undefined) headers['content-type'] = 'application/json';
      if (options.idempotencyKey !== undefined && method !== 'GET') {
        headers['idempotency-key'] = options.idempotencyKey;
      }
      if (useAuth && this.credentials) {
        headers.authorization = `Bearer ${await this.credentials.token()}`;
      }

      debugLog(ctx, `> ${method} ${redactUrl(url)} (attempt ${attempt})`);
      debugLog(ctx, `> headers ${JSON.stringify(redactHeaders(headers))}`);
      const started = ctx.now();
      let response: Response;
      try {
        response = await ctx.fetch(url, {
          method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          redirect: 'manual',
          signal: AbortSignal.timeout(ctx.retry.timeoutMs),
        });
      } catch (error) {
        const reason =
          error instanceof Error
            ? ((error.cause as Error)?.message ?? error.message)
            : String(error);
        debugLog(ctx, `< network error after ${ctx.now() - started} ms: ${reason}`);
        if (retriable && attempt < ctx.retry.maxAttempts) {
          await ctx.sleep(ctx.retry.networkBackoffMs * 2 ** (attempt - 1));
          continue;
        }
        throw new CliError(
          `Could not reach ${new URL(url).origin}: ${reason}`,
          undefined,
          retriable ? undefined : 'The request was not retried because it is not idempotent.',
        );
      }

      const elapsed = ctx.now() - started;
      const shown: Record<string, string> = {};
      for (const name of [
        'request-id',
        'ratelimit-policy',
        'ratelimit',
        'retry-after',
        'etag',
        'content-type',
      ]) {
        const value = response.headers.get(name);
        if (value) shown[name] = value;
      }
      debugLog(
        ctx,
        `< ${response.status} in ${elapsed} ms ${JSON.stringify(redactHeaders(shown))}`,
      );

      const { text, data } = await readBody(response);

      if (response.ok)
        return { status: response.status, headers: response.headers, data: data as T, text };

      if (response.status === 401 && useAuth && !refreshed && this.credentials?.onUnauthorized) {
        refreshed = true;
        if (await this.credentials.onUnauthorized()) {
          attempt--;
          continue;
        }
      }

      const retryAfter = parseRetryAfter(response.headers.get('retry-after'), Date.now());
      if (
        (response.status === 429 || response.status === 503) &&
        retryAfter !== undefined &&
        attempt < ctx.retry.maxAttempts &&
        retryAfter * 1000 <= ctx.retry.maxWaitMs
      ) {
        debugLog(ctx, `retrying after ${retryAfter} s (Retry-After)`);
        await ctx.sleep(retryAfter * 1000);
        continue;
      }

      const problem = toProblem(response.status, response.statusText, data, text);
      if (!problem.requestId) {
        const requestId = response.headers.get('request-id');
        if (requestId) problem.requestId = requestId;
      }
      throw new ApiError(response.status, problem, retryAfter);
    }
  }

  /** Follows every page the way `pagination` describes. Yields the items of each page. */
  async *pages<T = unknown>(
    options: RequestOptions,
    pagination: Pagination = DEFAULT_CURSOR_PAGINATION,
  ): AsyncGenerator<{ items: T[]; raw: unknown }> {
    if (pagination.style === 'page') {
      yield* this.numberedPages<T>(options, pagination);
      return;
    }
    let cursor = options.query?.[pagination.cursorParam];
    const seen = new Set<string>();
    for (;;) {
      const response = await this.request<Record<string, unknown> | null>({
        ...options,
        query: { ...options.query, [pagination.cursorParam]: cursor },
      });
      const body = response.data ?? {};
      yield { items: itemsOf<T>(body, pagination.itemsField), raw: body };
      const next = nextCursorOf(body, pagination);
      if (next === undefined) return;
      if (seen.has(next)) {
        throw new CliError('The API returned the same cursor twice. Stopping to avoid a loop.');
      }
      seen.add(next);
      cursor = next;
    }
  }

  private async *numberedPages<T>(
    options: RequestOptions,
    pagination: PagePagination,
  ): AsyncGenerator<{ items: T[]; raw: unknown }> {
    const first = Number(options.query?.[pagination.pageParam] ?? 1);
    let page = Number.isInteger(first) && first > 0 ? first : 1;
    let offset: number | undefined;
    let read = 0;
    for (;;) {
      const response = await this.request<Record<string, unknown> | null>({
        ...options,
        query: { ...options.query, [pagination.pageParam]: page },
      });
      const body = response.data ?? {};
      const items = itemsOf<T>(body, pagination.itemsField);
      yield { items, raw: body };
      if (items.length === 0) return;
      if (offset === undefined) {
        const size = pagination.pageSizeField ? body[pagination.pageSizeField] : undefined;
        offset = (page - 1) * (typeof size === 'number' && size > 0 ? size : items.length);
      }
      read += items.length;
      const total = body[pagination.totalField];
      if (typeof total !== 'number' || offset + read >= total) return;
      page++;
    }
  }
}

function itemsOf<T>(body: Record<string, unknown>, field: string): T[] {
  const items = body[field];
  return Array.isArray(items) ? (items as T[]) : [];
}

/** The cursor of the next page, or undefined on the last page. */
export function nextCursorOf(
  body: Record<string, unknown>,
  pagination: CursorPagination,
): string | undefined {
  const next = body[pagination.nextCursorField];
  if (typeof next !== 'string' || next === '') return undefined;
  if (pagination.hasMoreField && body[pagination.hasMoreField] !== true) return undefined;
  return next;
}

/** The number of the next page, or undefined on the last page. */
export function nextPageOf(
  body: Record<string, unknown>,
  pagination: PagePagination,
): number | undefined {
  const page = pagination.pageField ? body[pagination.pageField] : undefined;
  const size = pagination.pageSizeField ? body[pagination.pageSizeField] : undefined;
  const total = body[pagination.totalField];
  if (typeof page !== 'number' || typeof size !== 'number' || typeof total !== 'number') {
    return undefined;
  }
  return page * size < total ? page + 1 : undefined;
}
