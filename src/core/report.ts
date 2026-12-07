import type { CommandDef } from '../types.ts';
import { operationCommands, replaceNames, toolCommands } from './cli-text.ts';
import type { Context } from './context.ts';
import { ApiError, CliError, ExitCode, type Problem } from './errors.ts';
import { OAuthError } from './oauth.ts';
import { colors } from './output.ts';
import { redactText } from './redact.ts';
import { writeAccessHint } from './website.ts';

export interface ReportOptions {
  /** The command that reads the resource, for 428 advice. */
  commandHint?: string;
  /** The command table. Server names of operations and MCP tools become CLI commands. */
  commands?: readonly CommandDef[];
}

/** Codes whose server hint names a step outside the CLI. The CLI hint replaces it. */
const CLI_ONLY_HINT = new Set(['key_read_only']);

/** Extra advice for API errors whose fix is a CLI step. */
function cliHint(error: ApiError, commandHint?: string): string | undefined {
  const { status, problem } = error;
  if (status === 428 || problem.code === 'precondition_required') {
    return `This change needs --if-match <etag>. Read the resource first${commandHint ? ` (${commandHint})` : ''}: the ETag is in its output (the "etag" field or the ETag line). Then pass it with --if-match.`;
  }
  if (status === 412 || problem.code === 'precondition_failed') {
    return `The resource changed since you read it.${problem.etag ? ` Its current ETag is ${problem.etag}.` : ''} Read it again, reapply your change, and pass the new ETag with --if-match.`;
  }
  if (status === 401) return 'Run `aranx login`, or check ARANX_API_KEY.';
  if (problem.code === 'key_read_only') return writeAccessHint(undefined);
  if (status === 429 && error.retryAfterSeconds !== undefined) {
    return `Retry after ${error.retryAfterSeconds} seconds.`;
  }
  return undefined;
}

/** An operation name at the start of a server message, such as "public.keywords.create". */
const LEADING_OPERATION = /^[a-z][A-Za-z]*(?:\.[a-z][A-Za-z]*)+(?= )/;

/**
 * The problem in CLI terms: server operation names and MCP tool names become CLI commands,
 * and a server hint that names a step outside the CLI is dropped (cliHint gives the CLI one).
 */
export function cliProblem(error: ApiError, commands: readonly CommandDef[] = []): Problem {
  const operations = operationCommands(commands);
  const tools = toolCommands(commands);
  const rewrite = (text: string | undefined) =>
    text === undefined
      ? undefined
      : replaceNames(replaceNames(text, operations), tools).replace(
          LEADING_OPERATION,
          'This command',
        );
  const problem: Problem = { ...error.problem };
  if (problem.code === 'key_read_only') {
    problem.detail = 'This request needs write access, and this credential is read-only.';
  } else {
    problem.title = rewrite(problem.title);
    problem.detail = rewrite(problem.detail);
  }
  if (error.status === 401 || (problem.code && CLI_ONLY_HINT.has(problem.code))) {
    delete problem.hint;
  } else {
    problem.hint = rewrite(problem.hint);
  }
  for (const key of ['title', 'detail', 'hint'] as const) {
    if (problem[key] === undefined) delete problem[key];
  }
  return problem;
}

/** Prints an error to stderr and returns its exit code. */
export function reportError(
  ctx: Pick<Context, 'io' | 'color' | 'jsonFlag' | 'debug'>,
  error: unknown,
  options: ReportOptions = {},
): number {
  const { commandHint } = options;
  const c = colors(ctx.color);
  const out = ctx.io.stderr;

  if (error instanceof ApiError) {
    const problem = cliProblem(error, options.commands);
    const hints = [problem.hint, cliHint(error, commandHint)].filter(Boolean) as string[];
    if (ctx.jsonFlag) {
      out.write(
        `${JSON.stringify({ error: { ...problem, status: error.status, exitCode: error.exitCode, cliHint: cliHint(error, commandHint) } }, null, 2)}\n`,
      );
      return error.exitCode;
    }
    const lines = [
      `${c.red('Error')}: ${redactText(problem.title ?? `HTTP ${error.status}`)}${problem.code ? c.dim(` (${problem.code}, ${error.status})`) : c.dim(` (${error.status})`)}`,
    ];
    if (problem.detail && problem.detail !== problem.title)
      lines.push(`  ${redactText(problem.detail)}`);
    for (const item of problem.errors ?? [])
      lines.push(`  - ${item.path ? `${item.path}: ` : ''}${item.message}`);
    for (const hint of hints) lines.push(`${c.yellow('Hint')}: ${hint}`);
    if (problem.requestId) lines.push(c.dim(`Request ID: ${problem.requestId}`));
    out.write(`${lines.join('\n')}\n`);
    return error.exitCode;
  }

  if (error instanceof OAuthError) {
    out.write(`${c.red('Error')}: login failed: ${redactText(error.message)}\n`);
    return ExitCode.auth;
  }

  if (error instanceof CliError) {
    if (ctx.jsonFlag) {
      out.write(
        `${JSON.stringify({ error: { message: redactText(error.message), hint: error.hint, exitCode: error.exitCode } }, null, 2)}\n`,
      );
      return error.exitCode;
    }
    out.write(`${c.red('Error')}: ${redactText(error.message)}\n`);
    if (error.hint) out.write(`${c.yellow('Hint')}: ${error.hint}\n`);
    return error.exitCode;
  }

  const message = error instanceof Error ? error.message : String(error);
  out.write(`${c.red('Error')}: ${redactText(message)}\n`);
  if (ctx.debug && error instanceof Error && error.stack) out.write(`${redactText(error.stack)}\n`);
  return ExitCode.generic;
}
