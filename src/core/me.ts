import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { paths } from '../generated/schema.d.ts';
import type { Context } from './context.ts';
import type { ApiClient } from './http.ts';
import { readJson, writeJsonAtomic } from './store.ts';

export type Me = paths['/v1/me']['get']['responses'][200]['content']['application/json'];
export type MeWebsite = Me['websites'][number];

/** How long a /v1/me answer stays valid in the cache. */
export const ME_CACHE_TTL_MS = 60_000;

interface CacheEntry {
  key: string;
  apiUrl: string;
  fetchedAt: number;
  me: Me;
}

const memory = new Map<string, CacheEntry>();

/** Clears the in-process cache (tests and logout). */
export function clearMeMemoryCache(): void {
  memory.clear();
}

function cacheFile(ctx: Context): string {
  return join(ctx.configDir, 'cache', `me-${ctx.profile}.json`);
}

/**
 * GET /v1/me, cached for a minute per credential. The cache key is a hash of the token, so a
 * new login or another key never reads an old answer. The file holds no token.
 */
export async function getMe(ctx: Context, api: ApiClient): Promise<Me> {
  const token = (await api.currentToken()) ?? '';
  const key = createHash('sha256').update(token).digest('hex').slice(0, 32);
  const now = ctx.now();
  const fresh = (entry: CacheEntry | undefined) =>
    entry &&
    entry.key === key &&
    entry.apiUrl === ctx.apiUrl &&
    now - entry.fetchedAt < ME_CACHE_TTL_MS;

  const inMemory = memory.get(ctx.profile);
  if (fresh(inMemory)) return inMemory!.me;
  let onDisk: CacheEntry | undefined;
  try {
    onDisk = await readJson<CacheEntry>(cacheFile(ctx));
  } catch {
    onDisk = undefined;
  }
  if (fresh(onDisk)) {
    memory.set(ctx.profile, onDisk!);
    return onDisk!.me;
  }

  const response = await api.request<Me>({ method: 'GET', path: '/v1/me' });
  const entry: CacheEntry = { key, apiUrl: ctx.apiUrl, fetchedAt: now, me: response.data };
  memory.set(ctx.profile, entry);
  try {
    await writeJsonAtomic(cacheFile(ctx), entry, join(ctx.configDir, 'cache'));
  } catch {
    // A cache write failure only costs a request next time.
  }
  return response.data;
}
