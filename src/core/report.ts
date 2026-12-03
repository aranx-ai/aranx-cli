import type { Context } from './context.ts';
import { ApiError, CliError, ExitCode } from './errors.ts';
import { OAuthError } from './oauth.ts';
import { colors } from './output.ts';
import { redactText } from './redact.ts';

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
  if (status === 429 && error.retryAfterSeconds !== undefined) {
    return `Retry after ${error.retryAfterSeconds} seconds.`;
  }
  return undefined;
}

/** Prints an error to stderr and returns its exit code. */
export function reportError(
  ctx: Pick<Context, 'io' | 'color' | 'jsonFlag' | 'debug'>,
  error: unknown,
  commandHint?: string,
): number {
  const c = colors(ctx.color);
  const out = ctx.io.stderr;

  if (error instanceof ApiError) {
    const { problem } = error;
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
