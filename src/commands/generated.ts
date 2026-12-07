import { randomUUID } from 'node:crypto';
import { GLOBAL_FLAGS, parseFlags } from '../core/args.ts';
import { createApi } from '../core/auth.ts';
import { buildBody, readDataArg } from '../core/body.ts';
import type { Context } from '../core/context.ts';
import { CliError, ExitCode, UsageError } from '../core/errors.ts';
import type { ApiClient, QueryValue } from '../core/http.ts';
import { colors, printNdjson, printResult, renderTable } from '../core/output.ts';
import { checkWriteAccess, resolveWebsite } from '../core/website.ts';
import type { CommandDef, Pagination } from '../types.ts';
import { allFlags } from './flags.ts';
import { commandHelp } from './help.ts';

export interface PreparedRequest {
  method: string;
  path: string;
  query: Record<string, QueryValue>;
  headers: Record<string, string>;
  body: unknown;
  idempotencyKey?: string;
}

/** Asks the user to confirm a danger operation, or refuses when no terminal can answer. */
export async function confirmDanger(ctx: Context, what: string, yes: boolean): Promise<void> {
  if (yes) return;
  if (!ctx.io.stdinIsTTY || !ctx.io.stderr.isTTY) {
    throw new UsageError(
      `${what} needs confirmation.`,
      'Pass --yes to confirm when no terminal is attached.',
    );
  }
  const answer = (await ctx.io.prompt(`${what}. Continue? [y/N] `)).trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') throw new CliError('Cancelled.', ExitCode.generic);
}

function fillPath(path: string, values: Record<string, string>): string {
  return path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
    const value = values[name];
    if (value === undefined) throw new UsageError(`Missing <${name}>.`);
    return encodeURIComponent(value);
  });
}

function usageHint(command: CommandDef): string {
  return `Usage: aranx ${command.group} ${command.action}${command.positionals.map((p) => ` <${p}>`).join('')} [flags]`;
}

/** Checks arguments and required flags before any API call. */
export function validateInput(
  command: CommandDef,
  flags: Record<string, unknown>,
  positionals: string[],
): void {
  if (positionals.length > command.positionals.length) {
    throw new UsageError(
      `Unexpected argument "${positionals[command.positionals.length]}".`,
      usageHint(command),
    );
  }
  for (const param of command.params) {
    if (param.in === 'path') {
      const index = command.positionals.indexOf(param.name);
      if (flags[param.flag] === undefined && (index < 0 || !positionals[index])) {
        throw new UsageError(`Missing <${param.flag}>.`, usageHint(command));
      }
    } else if (param.required && flags[param.flag] === undefined) {
      throw new UsageError(`Missing required flag --${param.flag}.`);
    }
  }
}

/**
 * Turns parsed flags into a request. Exported for tests; `runGenerated` is the entry point.
 */
export async function prepareRequest(
  ctx: Context,
  command: CommandDef,
  flags: Record<string, unknown>,
  positionals: string[],
  websiteId: string | undefined,
): Promise<PreparedRequest> {
  validateInput(command, flags, positionals);
  const pathValues: Record<string, string> = {};
  if (websiteId) pathValues.websiteId = websiteId;
  const query: Record<string, QueryValue> = {};
  const headers: Record<string, string> = {};

  for (const param of command.params) {
    let value = flags[param.flag];
    if (param.in === 'path') {
      const index = command.positionals.indexOf(param.name);
      const positional = index >= 0 ? positionals[index] : undefined;
      if (positional !== undefined && value !== undefined && String(value) !== positional) {
        throw new UsageError(`<${param.flag}> is given twice with different values.`);
      }
      value = value ?? positional;
      if (value === undefined || value === '')
        throw new UsageError(`Missing <${param.flag}>.`, usageHint(command));
      pathValues[param.name] = String(value);
      continue;
    }
    if (value === undefined) {
      if (param.required) throw new UsageError(`Missing required flag --${param.flag}.`);
      continue;
    }
    if (param.in === 'query') query[param.name] = value as QueryValue;
    else headers[param.name] = Array.isArray(value) ? value.join(',') : String(value);
  }

  const data = typeof flags.data === 'string' ? await readDataArg(flags.data, ctx.io) : undefined;
  const body = await buildBody(command.body, flags, data, ctx.io);
  if (typeof flags['if-match'] === 'string') headers['if-match'] = flags['if-match'];

  const prepared: PreparedRequest = {
    method: command.method,
    path: fillPath(command.path, pathValues),
    query,
    headers,
    body,
  };
  if (command.method !== 'GET') {
    prepared.idempotencyKey =
      typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : randomUUID();
  }
  return prepared;
}

function describeTarget(command: CommandDef, positionals: string[], websiteName?: string): string {
  const id = positionals[0] ? ` ${positionals[0]}` : '';
  const site = websiteName ? ` on ${websiteName}` : '';
  return `"aranx ${command.group} ${command.action}${id}"${site} cannot be undone`;
}

async function printAll(
  ctx: Context,
  api: ApiClient,
  request: PreparedRequest,
  pagination: Pagination,
): Promise<void> {
  const rows: Record<string, unknown>[] = [];
  for await (const page of api.pages<Record<string, unknown>>({ ...request }, pagination)) {
    if (ctx.json) for (const item of page.items) printNdjson(ctx.io.stdout, item);
    else rows.push(...page.items);
  }
  if (!ctx.json)
    ctx.io.stdout.write(renderTable(rows, colors(ctx.color), ctx.io.stdout.columns ?? 120));
}

/** Runs one generated command. `argv` holds everything after the group and action words. */
export async function runGenerated(
  ctx: Context,
  command: CommandDef,
  argv: string[],
): Promise<number> {
  const parsed = parseFlags(argv, [...GLOBAL_FLAGS, ...allFlags(command)]);
  const { flags, positionals } = parsed;
  // `aranx websites get example.com`: a website path takes the website as its argument.
  if (
    command.path.endsWith('{websiteId}') &&
    command.positionals.length === 0 &&
    positionals.length === 1 &&
    flags.website === undefined
  ) {
    flags.website = positionals.shift();
  }
  if (flags.help) {
    ctx.io.stdout.write(
      commandHelp(command, ctx.color, Math.min(ctx.io.stdout.columns ?? 100, 100)),
    );
    return ExitCode.ok;
  }
  if (flags.all && !command.pagination) {
    throw new UsageError(
      `aranx ${command.group} ${command.action} has no pages; --all does not apply.`,
    );
  }

  validateInput(command, flags, positionals);
  if (
    command.access === 'danger' &&
    flags.yes !== true &&
    !(ctx.io.stdinIsTTY && ctx.io.stderr.isTTY)
  ) {
    throw new UsageError(
      `"aranx ${command.group} ${command.action}" needs confirmation.`,
      'Pass --yes to confirm when no terminal is attached.',
    );
  }
  const api = await createApi(ctx);

  const website = command.websiteScoped
    ? await resolveWebsite(ctx, api, typeof flags.website === 'string' ? flags.website : undefined)
    : undefined;
  const name = `${command.group} ${command.action}`;
  const request = await prepareRequest(ctx, command, flags, positionals, website?.id);
  await checkWriteAccess(ctx, api, command.access, {
    commandName: name,
    websiteId: website?.id,
    dryRun: isDryRun(request.body),
  });

  if (command.access === 'danger') {
    await confirmDanger(
      ctx,
      describeTarget(command, positionals, website?.name),
      flags.yes === true,
    );
  }

  if (flags.all && command.pagination) {
    await printAll(ctx, api, request, command.pagination);
    return ExitCode.ok;
  }

  const response = await api.request(request);

  if (command.raw && !ctx.jsonFlag) {
    const flag = command.params.find((param) => param.name === command.raw!.param)?.flag;
    const chosen = flag ? flags[flag] : undefined;
    if (typeof chosen === 'string' && command.raw.values.includes(chosen)) {
      const value = (response.data as Record<string, unknown> | null)?.[command.raw.field];
      if (typeof value === 'string') {
        ctx.io.stdout.write(value.endsWith('\n') ? value : `${value}\n`);
        return ExitCode.ok;
      }
    }
  }

  if (response.status === 204 || response.text === '') {
    if (!ctx.json) ctx.io.stderr.write('Done.\n');
    return ExitCode.ok;
  }
  printResult(ctx, response.data, {
    etag: response.headers.get('etag'),
    pagination: command.pagination,
    pageFlag: pageFlag(command),
  });
  return ExitCode.ok;
}

/** The flag that picks a page: the cursor or page parameter of the command. */
function pageFlag(command: CommandDef): string | undefined {
  const pagination = command.pagination;
  if (!pagination) return undefined;
  const name = pagination.style === 'cursor' ? pagination.cursorParam : pagination.pageParam;
  return command.params.find((param) => param.in === 'query' && param.name === name)?.flag;
}

/** The body asks the API for a dry run (`dryRun: true`). */
export function isDryRun(body: unknown): boolean {
  return (
    body !== null && typeof body === 'object' && (body as { dryRun?: unknown }).dryRun === true
  );
}
