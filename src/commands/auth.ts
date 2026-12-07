import { join } from 'node:path';
import { type FlagSpec, GLOBAL_FLAGS, parseFlags } from '../core/args.ts';
import { API_KEY_PREFIX, createApi, resolveCredentials } from '../core/auth.ts';
import { type Context, DEFAULT_API_URL } from '../core/context.ts';
import { AuthError, CliError, ExitCode, UsageError } from '../core/errors.ts';
import { ApiClient } from '../core/http.ts';
import { clearMeMemoryCache, getMe, type Me } from '../core/me.ts';
import { GRANT_LIFETIME_MS, oauthLogin, revokeCredential } from '../core/oauth.ts';
import { colors, printJson, renderKeyValue } from '../core/output.ts';
import { removeFile } from '../core/store.ts';

function help(ctx: Context, text: string): number {
  ctx.io.stdout.write(text);
  return ExitCode.ok;
}

const LOGIN_FLAGS: FlagSpec[] = [
  {
    name: 'with-token',
    type: 'boolean',
    description: 'Read a personal key (aranx_user_...) from stdin and store it',
  },
  {
    name: 'read-only',
    type: 'boolean',
    description: 'Ask for read access only (scope aranx.read)',
  },
  {
    name: 'no-browser',
    type: 'boolean',
    description: 'Print the login URL without opening a browser',
  },
];

const LOGIN_HELP = `Log in to the Aranx API.

Usage
  aranx login                    OAuth in the browser (default)
  aranx login --with-token       read a personal key from stdin
  aranx login --read-only        OAuth with read access only

Flags
  --with-token   Read a personal key (aranx_user_...) from stdin and store it
  --read-only    Ask for read access only (scope aranx.read)
  --no-browser   Print the login URL without opening a browser

The OAuth login opens your browser and listens on 127.0.0.1 for the answer.
There is no device flow: on a server or in CI, set ARANX_API_KEY instead.

Examples
  aranx login
  pbpaste | aranx login --with-token
  aranx login --profile dev --api-url https://api.dev.aranx.com
`;

async function rememberApiUrl(ctx: Context): Promise<void> {
  const settings = await ctx.config.getProfile(ctx.profile);
  if (settings.apiUrl !== ctx.apiUrl && (settings.apiUrl || ctx.apiUrl !== DEFAULT_API_URL)) {
    await ctx.config.updateProfile(ctx.profile, (current) => ({ ...current, apiUrl: ctx.apiUrl }));
  }
}

function greet(ctx: Context, me: Me): void {
  const c = colors(ctx.color);
  const who = me.user.email ?? me.user.id;
  ctx.io.stderr.write(
    `${c.green('Logged in')} as ${who} (${me.credential.type}, ${me.credential.access} access, profile "${ctx.profile}").\n`,
  );
}

export async function runLogin(ctx: Context, argv: string[]): Promise<number> {
  const { flags, positionals } = parseFlags(argv, [...GLOBAL_FLAGS, ...LOGIN_FLAGS]);
  if (flags.help) return help(ctx, LOGIN_HELP);
  if (positionals.length > 0) {
    throw new UsageError(
      `Unexpected argument "${positionals[0]}".`,
      'Never pass a key on the command line. Pipe it: `aranx login --with-token < key.txt`.',
    );
  }
  if (ctx.env.ARANX_API_KEY) {
    ctx.io.stderr.write(
      'Note: ARANX_API_KEY is set and wins over a stored login while it stays set.\n',
    );
  }

  if (flags['with-token']) {
    if (ctx.io.stdinIsTTY) {
      throw new UsageError(
        '--with-token reads the key from stdin.',
        'Pipe it: `aranx login --with-token < key.txt`.',
      );
    }
    const key = (await ctx.io.readStdin()).trim();
    if (!key)
      throw new UsageError('stdin is empty. Pipe a personal key into `aranx login --with-token`.');
    if (!key.startsWith(API_KEY_PREFIX) || /\s/.test(key)) {
      throw new UsageError(
        `That is not a personal key. Personal keys start with ${API_KEY_PREFIX}.`,
      );
    }
    const probe = new ApiClient(ctx, { source: 'stored', type: 'api-key', token: async () => key });
    const me = (await probe.request<Me>({ method: 'GET', path: '/v1/me' })).data;
    await ctx.credentials.write(ctx.profile, {
      type: 'api-key',
      apiUrl: ctx.apiUrl,
      key,
      savedAt: ctx.now(),
    });
    await rememberApiUrl(ctx);
    greet(ctx, me);
    return ExitCode.ok;
  }

  await oauthLogin(ctx, {
    readOnly: flags['read-only'] === true,
    noBrowser: flags['no-browser'] === true,
  });
  await rememberApiUrl(ctx);
  clearMeMemoryCache();
  const withStored = { ...ctx, env: { ...ctx.env, ARANX_API_KEY: undefined } };
  const api = await createApi(withStored);
  greet(ctx, await getMe(withStored, api));
  return ExitCode.ok;
}

export async function runLogout(ctx: Context, argv: string[]): Promise<number> {
  const { flags } = parseFlags(argv, GLOBAL_FLAGS);
  if (flags.help) {
    return help(
      ctx,
      'Revoke the stored login of the profile and delete its credentials.\n\nUsage\n  aranx logout [--profile <name>]\n',
    );
  }
  const stored = await ctx.credentials.read(ctx.profile);
  if (!stored) {
    ctx.io.stderr.write(`Profile "${ctx.profile}" has no stored login.\n`);
  } else {
    if (stored.type === 'oauth') {
      try {
        await revokeCredential(ctx, stored);
      } catch (error) {
        ctx.io.stderr.write(
          `Could not revoke the token (${(error as Error).message}). Deleting it anyway.\n`,
        );
      }
    }
    await ctx.credentials.remove(ctx.profile);
    await ctx.config.forgetLogin(ctx.profile);
    await removeFile(join(ctx.configDir, 'cache', `me-${ctx.profile}.json`));
    clearMeMemoryCache();
    ctx.io.stderr.write(
      stored.type === 'oauth'
        ? `Logged out of profile "${ctx.profile}". The grant is revoked.\n`
        : `Deleted the stored personal key of profile "${ctx.profile}". Revoke the key in the Aranx app if it leaked.\n`,
    );
  }
  if (ctx.env.ARANX_API_KEY) ctx.io.stderr.write('ARANX_API_KEY is still set in this shell.\n');
  return ExitCode.ok;
}

export async function runWhoami(ctx: Context, argv: string[]): Promise<number> {
  const { flags } = parseFlags(argv, GLOBAL_FLAGS);
  if (flags.help)
    return help(
      ctx,
      'Show the user, organization, credential, and websites (GET /v1/me).\n\nUsage\n  aranx whoami [--json]\n',
    );
  const api = await createApi(ctx);
  const me = await getMe(ctx, api);
  if (ctx.json) {
    printJson(ctx.io.stdout, me);
    return ExitCode.ok;
  }
  const c = colors(ctx.color);
  const settings = await ctx.config.getProfile(ctx.profile);
  ctx.io.stdout.write(
    renderKeyValue(
      {
        user: me.user.email ?? me.user.id,
        // The name of the organization you are an admin of. A website's organizationName names
        // the owner of a shared website, not yours, so it never fills this line.
        organization: me.organization?.companyName?.trim() || null,
        credential: `${me.credential.type}, ${me.credential.access} access`,
        websites: me.websites.length,
        profile: ctx.profile,
        apiUrl: ctx.apiUrl,
        defaultWebsite: settings.website
          ? `${settings.website.name ?? ''} ${settings.website.id}`.trim()
          : null,
      },
      c,
    ),
  );
  if (me.websites.length > 0) {
    ctx.io.stdout.write('\n');
    for (const site of me.websites) {
      const access = site.permissions.write ? 'read/write' : 'read';
      ctx.io.stdout.write(
        `  ${site.id}  ${site.name}  ${c.dim(`${site.url}  ${site.role}  ${access}`)}\n`,
      );
    }
  }
  return ExitCode.ok;
}

function formatTime(ms: number, now: number): string {
  const minutes = Math.round((ms - now) / 60_000);
  const when = new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
  if (minutes < 0) return `${when} (expired)`;
  if (minutes < 120) return `${when} (in ${minutes} min)`;
  return `${when} (in ${Math.round(minutes / 1440)} days)`;
}

export async function runAuth(ctx: Context, argv: string[]): Promise<number> {
  const { flags, positionals } = parseFlags(argv, GLOBAL_FLAGS);
  const sub = positionals[0];
  if (flags.help || !sub) {
    return help(
      ctx,
      'Usage\n  aranx auth status [--json]   Show the credential source, type, access, and expiry\n',
    );
  }
  if (sub !== 'status')
    throw new UsageError(`Unknown command "auth ${sub}".`, 'Run `aranx auth status`.');

  const status: Record<string, unknown> = { profile: ctx.profile, apiUrl: ctx.apiUrl };
  const envKey = ctx.env.ARANX_API_KEY;
  const stored = await ctx.credentials.read(ctx.profile).catch(() => undefined);
  if (envKey) {
    Object.assign(status, { source: 'ARANX_API_KEY', type: 'api-key' });
  } else if (stored?.type === 'api-key') {
    Object.assign(status, { source: ctx.credentials.fileFor(ctx.profile), type: 'api-key' });
  } else if (stored?.type === 'oauth') {
    Object.assign(status, {
      source: ctx.credentials.fileFor(ctx.profile),
      type: 'oauth',
      scope: stored.scope,
      accessTokenExpires: formatTime(stored.expiresAt, ctx.now()),
      grantEnds: formatTime(stored.grantedAt + GRANT_LIFETIME_MS, ctx.now()),
      clientId: stored.clientId.startsWith('https://') ? stored.clientId : 'registered (dynamic)',
    });
  } else {
    Object.assign(status, { source: null, type: null, loggedIn: false });
  }

  let exit: number = ExitCode.ok;
  if (status.type) {
    try {
      const credentials = await resolveCredentials(ctx);
      const me = await getMe(ctx, new ApiClient(ctx, credentials));
      Object.assign(status, {
        loggedIn: true,
        user: me.user.email ?? me.user.id,
        access: me.credential.access,
        websites: me.credential.websiteIds ?? 'all',
      });
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      Object.assign(status, { loggedIn: false, error: error.message });
      exit =
        error instanceof AuthError || error.exitCode === ExitCode.auth
          ? ExitCode.auth
          : error.exitCode;
    }
  } else {
    exit = ExitCode.auth;
  }

  if (ctx.json) printJson(ctx.io.stdout, status);
  else ctx.io.stdout.write(renderKeyValue(status, colors(ctx.color)));
  if (!status.type && !ctx.json) {
    ctx.io.stderr.write('Not logged in. Run `aranx login`, or set ARANX_API_KEY.\n');
  }
  return exit;
}
