import type { Context } from './context.ts';
import { AuthError } from './errors.ts';
import { ApiClient, type CredentialProvider } from './http.ts';
import { EXPIRY_SKEW_MS, refreshCredential } from './oauth.ts';
import type { OAuthCredential, StoredCredential } from './store.ts';

export const API_KEY_PREFIX = 'aranx_user_';

/**
 * Picks the credential for a request: ARANX_API_KEY wins, then the profile's stored login.
 * Returns undefined when there is none.
 */
export async function resolveCredentials(ctx: Context): Promise<CredentialProvider | undefined> {
  const envKey = ctx.env.ARANX_API_KEY?.trim();
  if (envKey) {
    return { source: 'env', type: 'api-key', token: async () => envKey };
  }

  const stored = await ctx.credentials.read(ctx.profile);
  if (!stored) return undefined;
  checkApiUrl(ctx, stored);

  if (stored.type === 'api-key') {
    return { source: 'stored', type: 'api-key', token: async () => stored.key };
  }

  let current: OAuthCredential = stored;
  return {
    source: 'stored',
    type: 'oauth',
    async token() {
      if (current.expiresAt - EXPIRY_SKEW_MS <= ctx.now()) {
        current = await refreshCredential(ctx);
      }
      return current.accessToken;
    },
    async onUnauthorized() {
      const stale = current.accessToken;
      current = await refreshCredential(ctx, { force: true, staleAccessToken: stale });
      return current.accessToken !== stale;
    },
  };
}

function checkApiUrl(ctx: Context, stored: StoredCredential): void {
  if (stored.apiUrl && stored.apiUrl !== ctx.apiUrl) {
    throw new AuthError(
      `Profile "${ctx.profile}" is logged in to ${stored.apiUrl}, not ${ctx.apiUrl}.`,
      `Use another profile (--profile) for ${ctx.apiUrl}, or run \`aranx login\` again.`,
    );
  }
}

/** An API client with the profile's credentials (or none, for unauthenticated calls). */
export async function createApi(ctx: Context): Promise<ApiClient> {
  return new ApiClient(ctx, await resolveCredentials(ctx));
}
