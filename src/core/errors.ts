/** Exit codes. README "Exit codes" documents them; keep both in sync. */
export const ExitCode = {
  ok: 0,
  generic: 1,
  usage: 2,
  auth: 3,
  permission: 4,
  notFound: 5,
  conflict: 6,
  rateLimit: 7,
  paymentRequired: 8,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/** An RFC 9457 problem document as the Aranx API sends it. */
export interface Problem {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  code?: string;
  requestId?: string;
  hint?: string;
  errors?: Array<{ path: string; message: string }>;
  etag?: string;
  existingId?: string;
}

/** An error the CLI reports to the user and exits with. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCode = ExitCode.generic,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

export class UsageError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, ExitCode.usage, hint);
    this.name = 'UsageError';
  }
}

export class AuthError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, ExitCode.auth, hint);
    this.name = 'AuthError';
  }
}

export class PermissionError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, ExitCode.permission, hint);
    this.name = 'PermissionError';
  }
}

/** A non-2xx answer from the API. */
export class ApiError extends CliError {
  constructor(
    readonly status: number,
    readonly problem: Problem,
    readonly retryAfterSeconds?: number,
  ) {
    super(
      problem.detail || problem.title || `The API answered ${status}`,
      exitCodeFor(status, problem.code),
      problem.hint,
    );
    this.name = 'ApiError';
  }
}

/** Maps an HTTP status and problem code to an exit code. */
export function exitCodeFor(status: number, code?: string): ExitCode {
  if (code === 'subscription_required') return ExitCode.paymentRequired;
  if (code === 'daily_budget_exceeded' || code === 'rate_limited') return ExitCode.rateLimit;
  switch (status) {
    case 400:
    case 422:
      return ExitCode.usage;
    case 401:
      return ExitCode.auth;
    case 402:
      return ExitCode.paymentRequired;
    case 403:
      return ExitCode.permission;
    case 404:
    case 410:
      return ExitCode.notFound;
    case 409:
    case 412:
    case 428:
      return ExitCode.conflict;
    case 429:
      return ExitCode.rateLimit;
    default:
      return ExitCode.generic;
  }
}
