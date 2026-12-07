import { randomUUID } from 'node:crypto';
import { type FlagSpec, GLOBAL_FLAGS, parseFlags } from '../core/args.ts';
import { createApi } from '../core/auth.ts';
import { readDataArg } from '../core/body.ts';
import type { Context } from '../core/context.ts';
import { ExitCode, UsageError } from '../core/errors.ts';
import type { QueryValue } from '../core/http.ts';
import { printNdjson, printResult } from '../core/output.ts';
import { checkWriteAccess, findWebsite, resolveWebsite } from '../core/website.ts';
import { COMMON_COMMAND_FLAGS } from './flags.ts';
import { isDryRun } from './generated.ts';

// ---------------------------------------------------------------------------------------------
// aranx websites use

const USE_HELP = `Set the default website of the profile. Website commands use it when you
pass no --website.

Usage
  aranx websites use <id|url|name>
  aranx websites use --clear
  aranx websites use            show the current default
`;

export async function runWebsitesUse(ctx: Context, argv: string[]): Promise<number> {
  const { flags, positionals } = parseFlags(argv, [
    ...GLOBAL_FLAGS,
    { name: 'clear', type: 'boolean', description: 'Remove the default' },
  ]);
  if (flags.help) {
    ctx.io.stdout.write(USE_HELP);
    return ExitCode.ok;
  }
  if (flags.clear) {
    await ctx.config.updateProfile(ctx.profile, ({ website: _removed, ...rest }) => rest);
    ctx.io.stderr.write(`Cleared the default website of profile "${ctx.profile}".\n`);
    return ExitCode.ok;
  }
  const query = positionals[0];
  if (!query) {
    const settings = await ctx.config.getProfile(ctx.profile);
    if (ctx.json) printResult(ctx, settings.website ?? null);
    else if (settings.website) {
      ctx.io.stdout.write(
        `${settings.website.id}  ${settings.website.name ?? ''}  ${settings.website.url ?? ''}`.trimEnd() +
          '\n',
      );
    } else
      ctx.io.stderr.write('No default website. Set one with `aranx websites use <id|url|name>`.\n');
    return ExitCode.ok;
  }
  if (positionals.length > 1)
    throw new UsageError(`Unexpected argument "${positionals[1]}".`, 'Quote a name with spaces.');
  const api = await createApi(ctx);
  const site = await findWebsite(api, query);
  await ctx.config.updateProfile(ctx.profile, (current) => ({
    ...current,
    website: { id: site.id, name: site.name, url: site.url },
  }));
  ctx.io.stderr.write(`Default website of profile "${ctx.profile}": ${site.name} (${site.id}).\n`);
  return ExitCode.ok;
}

// ---------------------------------------------------------------------------------------------
// aranx api

const API_FLAGS: FlagSpec[] = [
  COMMON_COMMAND_FLAGS.data,
  {
    name: 'query',
    short: 'q',
    type: 'array',
    valueName: 'key=value',
    description: 'Query parameter, repeatable',
  },
  {
    name: 'header',
    short: 'H',
    type: 'array',
    valueName: 'name:value',
    description: 'Request header, repeatable',
  },
  COMMON_COMMAND_FLAGS.website,
  COMMON_COMMAND_FLAGS.all,
  COMMON_COMMAND_FLAGS.ifMatch,
  COMMON_COMMAND_FLAGS.idempotencyKey,
];

const API_HELP = `Call any API path with your credentials, retries, and error handling.

Usage
  aranx api <method> <path> [flags]

The path starts with /v1. {websiteId} in the path becomes the resolved
website (--website, the profile default, ARANX_WEBSITE, or your only website).
Writes get an Idempotency-Key automatically.

Flags
  --data <json|@file|->      Request body
  -q, --query <key=value>    Query parameter, repeatable
  -H, --header <name:value>  Request header, repeatable
  --website <id|url|name>    Website for {websiteId}
  --all                      Follow nextCursor and print every item
  --if-match <etag>          If-Match header
  --idempotency-key <key>    Idempotency-Key (default: a new UUID)

Examples
  aranx api GET /v1/me
  aranx api GET '/v1/websites/{websiteId}/keywords' -q status=planned --all
  aranx api POST '/v1/websites/{websiteId}/keywords' --data '{"keyword":"best running shoes"}'
`;

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export async function runApi(ctx: Context, argv: string[]): Promise<number> {
  // The query and header flags hold commas, so they are not split.
  const specs = [...GLOBAL_FLAGS, ...API_FLAGS].map((spec) =>
    spec.name === 'query' || spec.name === 'header' ? { ...spec, type: 'string' as const } : spec,
  );
  const queries: string[] = [];
  const headerArgs: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const take = (list: string[], prefix: string) => {
      if (arg.startsWith(`${prefix}=`)) list.push(arg.slice(prefix.length + 1));
      else list.push(argv[++i] ?? '');
    };
    if (arg === '-q' || arg === '--query' || arg.startsWith('--query=')) take(queries, '--query');
    else if (arg === '-H' || arg === '--header' || arg.startsWith('--header='))
      take(headerArgs, '--header');
    else rest.push(arg);
  }
  const { flags, positionals } = parseFlags(rest, specs);
  if (flags.help || positionals.length === 0) {
    ctx.io.stdout.write(API_HELP);
    return flags.help ? ExitCode.ok : ExitCode.usage;
  }
  const [rawMethod, rawPath, extra] = positionals;
  const method = rawMethod!.toUpperCase();
  if (!METHODS.has(method))
    throw new UsageError(`Unknown method "${rawMethod}". Use GET, POST, PUT, PATCH, or DELETE.`);
  if (!rawPath) throw new UsageError('Missing <path>.', 'Example: aranx api GET /v1/me');
  if (extra) throw new UsageError(`Unexpected argument "${extra}".`);
  if (!rawPath.startsWith('/'))
    throw new UsageError('The path must start with "/", for example /v1/me.');

  const query: Record<string, QueryValue> = {};
  for (const entry of queries) {
    const eq = entry.indexOf('=');
    if (eq <= 0) throw new UsageError(`--query needs key=value, got "${entry}".`);
    const key = entry.slice(0, eq);
    const value = entry.slice(eq + 1);
    const existing = query[key];
    query[key] =
      existing === undefined
        ? value
        : [...(Array.isArray(existing) ? existing : [String(existing)]), value];
  }
  const headers: Record<string, string> = {};
  for (const entry of headerArgs) {
    const colon = entry.indexOf(':');
    if (colon <= 0) throw new UsageError(`--header needs name:value, got "${entry}".`);
    const name = entry.slice(0, colon).trim().toLowerCase();
    if (name === 'authorization')
      throw new UsageError(
        'aranx api sets Authorization itself. Do not pass tokens on the command line.',
      );
    headers[name] = entry.slice(colon + 1).trim();
  }
  if (typeof flags['if-match'] === 'string') headers['if-match'] = flags['if-match'];

  const api = await createApi(ctx);
  let path = rawPath;
  let websiteId: string | undefined;
  if (path.includes('{websiteId}')) {
    const website = await resolveWebsite(
      ctx,
      api,
      typeof flags.website === 'string' ? flags.website : undefined,
    );
    websiteId = website.id;
    path = path.replaceAll('{websiteId}', encodeURIComponent(website.id));
  } else {
    const literal = /^\/v1\/websites\/([^/?#]+)/.exec(path)?.[1];
    if (literal) websiteId = decodeURIComponent(literal);
  }
  const body = typeof flags.data === 'string' ? await readDataArg(flags.data, ctx.io) : undefined;
  // Every operation that is not a GET changes data, so a read-only credential gets 403.
  await checkWriteAccess(ctx, api, method === 'GET' ? 'read' : 'write', {
    commandName: `api ${method} ${rawPath}`,
    websiteId,
    dryRun: isDryRun(body),
  });
  const request = {
    method,
    path,
    query,
    headers,
    body,
    idempotencyKey:
      method === 'GET'
        ? undefined
        : typeof flags['idempotency-key'] === 'string'
          ? flags['idempotency-key']
          : randomUUID(),
  };

  if (flags.all) {
    const rows: unknown[] = [];
    for await (const page of api.pages(request)) {
      if (ctx.json) for (const item of page.items) printNdjson(ctx.io.stdout, item);
      else rows.push(...page.items);
    }
    if (!ctx.json) printResult(ctx, { data: rows });
    return ExitCode.ok;
  }
  const response = await api.request(request);
  if (response.text === '') {
    if (!ctx.json) ctx.io.stderr.write(`${response.status}\n`);
    return ExitCode.ok;
  }
  printResult(ctx, response.data, { etag: response.headers.get('etag') });
  return ExitCode.ok;
}
