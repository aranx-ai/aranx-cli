import type { Access } from '../types.ts';
import type { Context } from './context.ts';
import { CliError, ExitCode, PermissionError, UsageError } from './errors.ts';
import type { ApiClient } from './http.ts';
import { getMe } from './me.ts';

export interface WebsiteRef {
  id: string;
  name?: string;
  url?: string;
  /** Where the choice came from, for messages. */
  source: 'flag' | 'default' | 'env' | 'only';
}

interface WebsiteSummary {
  id: string;
  name: string;
  url: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "https://www.Example.com/" -> "example.com". */
export function normalizeSiteUrl(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

async function listWebsites(api: ApiClient): Promise<WebsiteSummary[]> {
  const all: WebsiteSummary[] = [];
  for await (const page of api.pages<WebsiteSummary>({
    method: 'GET',
    path: '/v1/websites',
    query: { limit: 100 },
  })) {
    all.push(...page.items);
  }
  return all;
}

/** Finds one website by ID, URL, or name in /v1/websites. */
export async function findWebsite(api: ApiClient, query: string): Promise<WebsiteSummary> {
  const sites = await listWebsites(api);
  const wanted = query.trim();
  const byId = sites.find((site) => site.id === wanted);
  if (byId) return byId;
  const host = normalizeSiteUrl(wanted);
  const byUrl = sites.filter((site) => normalizeSiteUrl(site.url) === host);
  if (byUrl.length === 1) return byUrl[0]!;
  const byName = sites.filter((site) => site.name.toLowerCase() === wanted.toLowerCase());
  if (byName.length === 1) return byName[0]!;
  const matches = byUrl.length > 1 ? byUrl : byName;
  if (matches.length > 1) {
    throw new UsageError(
      `"${query}" matches ${matches.length} websites.`,
      `Use an ID: ${matches.map((site) => `${site.id} (${site.name})`).join(', ')}`,
    );
  }
  throw new CliError(
    `No website matches "${query}".`,
    ExitCode.notFound,
    'Run `aranx websites list` to see your websites.',
  );
}

/**
 * The website for a website-scoped command: --website, else the profile default
 * (`aranx websites use`), else ARANX_WEBSITE, else the only website the caller has.
 */
export async function resolveWebsite(
  ctx: Context,
  api: ApiClient,
  flag: string | undefined,
): Promise<WebsiteRef> {
  const settings = await ctx.config.getProfile(ctx.profile);
  const candidates: Array<[string | undefined, WebsiteRef['source']]> = [
    [flag, 'flag'],
    [settings.website?.id, 'default'],
    [ctx.env.ARANX_WEBSITE, 'env'],
  ];
  for (const [value, source] of candidates) {
    if (!value) continue;
    if (UUID.test(value)) {
      if (source === 'default') return { id: value, name: settings.website?.name, source };
      return { id: value, source };
    }
    const site = await findWebsite(api, value);
    return { id: site.id, name: site.name, url: site.url, source };
  }

  const me = await getMe(ctx, api);
  if (me.websites.length === 1) {
    const only = me.websites[0]!;
    return { id: only.id, name: only.name, url: only.url, source: 'only' };
  }
  if (me.websites.length === 0) {
    throw new CliError('Your account has no websites.', ExitCode.notFound);
  }
  throw new UsageError(
    'This command needs a website.',
    'Pass --website <id|url|name>, or set a default with `aranx websites use <id|url|name>`.',
  );
}

export interface WriteCheck {
  /** Words that name the command in messages, such as "keywords create". */
  commandName: string;
  websiteId?: string;
  /** The command runs as a dry run. The API still needs write access for it. */
  dryRun?: boolean;
}

/** The CLI step that gives a credential write access. */
export function writeAccessHint(type: string | undefined): string {
  if (type === 'oauth') return 'Run `aranx login` again and choose read and write.';
  if (type === 'api-key')
    return 'Use a personal key with write access: `aranx login --with-token`, or ARANX_API_KEY.';
  return 'Run `aranx login` and choose read and write, or use a personal key with write access.';
}

/**
 * Refuses a write or danger command before it calls the API when /v1/me says the credential
 * is read-only or cannot change the website.
 */
export async function checkWriteAccess(
  ctx: Context,
  api: ApiClient,
  access: Access,
  check: WriteCheck,
): Promise<void> {
  if (access === 'read') return;
  const { commandName, websiteId, dryRun } = check;
  const me = await getMe(ctx, api);
  if (me.credential.access === 'read') {
    throw new PermissionError(
      dryRun
        ? `A dry run of "aranx ${commandName}" writes nothing, but the API still needs write access for it, and this credential is read-only.`
        : `"aranx ${commandName}" changes data, and this credential is read-only.`,
      writeAccessHint(me.credential.type),
    );
  }
  if (!websiteId) return;
  if (me.credential.websiteIds && !me.credential.websiteIds.includes(websiteId)) {
    throw new PermissionError(`This credential cannot reach website ${websiteId}.`);
  }
  const site = me.websites.find((entry) => entry.id === websiteId);
  if (site && !site.permissions.write) {
    throw new PermissionError(
      `You can read ${site.name} but not change it (role ${site.role}).`,
      'Ask an admin of the website for the manager role.',
    );
  }
}
