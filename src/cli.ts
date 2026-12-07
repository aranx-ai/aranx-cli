import { runAuth, runLogin, runLogout, runWhoami } from './commands/auth.ts';
import { runCompletion } from './commands/completion.ts';
import { COMMON_COMMAND_FLAGS } from './commands/flags.ts';
import { runGenerated } from './commands/generated.ts';
import { commandHelp, groupHelp, rootHelp } from './commands/help.ts';
import { runApi, runWebsitesUse } from './commands/misc.ts';
import { closest, globalValueFlags, positionalIndexes } from './core/args.ts';
import {
  type Context,
  createStores,
  DEFAULT_API_URL,
  DEFAULT_RETRY,
  type Io,
  normalizeApiUrl,
  type RetryPolicy,
} from './core/context.ts';
import { ExitCode, UsageError } from './core/errors.ts';
import { colorEnabled } from './core/output.ts';
import { reportError } from './core/report.ts';
import { configDir, type Env, validateProfile } from './core/store.ts';
import { commands as generatedCommands, groups as generatedGroups } from './generated/commands.ts';
import type { CommandDef, GroupDef } from './types.ts';
import { VERSION } from './version.ts';

export interface RunOptions {
  argv: string[];
  env: Env;
  io: Io;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  retry?: Partial<RetryPolicy>;
  /** Replaces the generated command table (tests). */
  commands?: readonly CommandDef[];
  groups?: readonly GroupDef[];
}

/** Values of global flags, read before the command is known. */
function scanGlobals(argv: readonly string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') break;
    for (const name of ['profile', 'api-url']) {
      if (arg === `--${name}`) out[name] = argv[i + 1] ?? '';
      else if (arg.startsWith(`--${name}=`)) out[name] = arg.slice(name.length + 3);
    }
    if (arg === '--json') out.json = true;
    if (arg === '--debug') out.debug = true;
    if (arg === '--no-color') out['no-color'] = true;
    if (arg === '--help' || arg === '-h') out.help = true;
    if (arg === '--version' || arg === '-v') out.version = true;
  }
  return out;
}

async function buildContext(
  options: RunOptions,
  globals: Record<string, string | boolean>,
): Promise<Context> {
  const { env, io } = options;
  const dir = configDir(env);
  const stores = createStores(dir);
  const profile = validateProfile(
    (typeof globals.profile === 'string' && globals.profile) || env.ARANX_PROFILE || 'default',
  );
  const json = globals.json === true || !io.stdout.isTTY;
  const color = colorEnabled(io.stdout, env, globals['no-color'] === true);
  const settings = await stores.config.getProfile(profile).catch(() => ({ apiUrl: undefined }));
  const rawUrl =
    (typeof globals['api-url'] === 'string' && globals['api-url']) ||
    env.ARANX_API_URL ||
    settings.apiUrl ||
    DEFAULT_API_URL;
  let apiUrl: string;
  try {
    apiUrl = normalizeApiUrl(rawUrl);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  return {
    io,
    env,
    fetch: options.fetch ?? globalThis.fetch,
    now: options.now ?? Date.now,
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    profile,
    apiUrl,
    debug: globals.debug === true,
    json,
    jsonFlag: globals.json === true,
    color,
    configDir: dir,
    ...stores,
    retry: { ...DEFAULT_RETRY, ...options.retry },
  };
}

function without(argv: readonly string[], indexes: number[]): string[] {
  const drop = new Set(indexes);
  return argv.filter((_, i) => !drop.has(i));
}

/** Runs the CLI and returns the exit code. Never calls process.exit. */
export async function run(options: RunOptions): Promise<number> {
  const commands = options.commands ?? generatedCommands;
  const groups = options.groups ?? generatedGroups;
  const { argv, io } = options;
  const globals = scanGlobals(argv);
  const fallback = {
    io,
    color: colorEnabled(io.stderr, options.env, globals['no-color'] === true),
    jsonFlag: globals.json === true,
    debug: globals.debug === true,
  };

  let ctx: Context;
  try {
    ctx = await buildContext(options, globals);
  } catch (error) {
    return reportError(fallback, error);
  }

  const width = Math.min(io.stdout.columns ?? 100, 100);
  const valueFlags = globalValueFlags(Object.values(COMMON_COMMAND_FLAGS));
  const positions = positionalIndexes(argv, valueFlags);
  const word = (n: number) => (positions[n] === undefined ? undefined : argv[positions[n]!]);
  const first = word(0);
  let commandHint: string | undefined;

  try {
    if (!first || first === 'help') {
      if (globals.version && !first) {
        io.stdout.write(`aranx ${VERSION}\n`);
        return ExitCode.ok;
      }
      const target = first === 'help' ? word(1) : undefined;
      if (target) {
        const group = groups.find((entry) => entry.name === target);
        const action = word(2);
        const command = commands.find((entry) => entry.group === target && entry.action === action);
        if (command) io.stdout.write(commandHelp(command, ctx.color, width));
        else if (group) io.stdout.write(groupHelp(group, commands, ctx.color, width));
        else throw new UsageError(`Unknown command "${target}".`);
        return ExitCode.ok;
      }
      io.stdout.write(rootHelp(groups, commands, ctx.color, width));
      return first || globals.help ? ExitCode.ok : argv.length === 0 ? ExitCode.ok : ExitCode.usage;
    }

    const rest1 = without(argv, positions.slice(0, 1));
    switch (first) {
      case 'login':
        return await runLogin(ctx, rest1);
      case 'logout':
        return await runLogout(ctx, rest1);
      case 'whoami':
        return await runWhoami(ctx, rest1);
      case 'auth':
        return await runAuth(ctx, rest1);
      case 'api':
        return await runApi(ctx, rest1);
      case 'completion':
        return await runCompletion(ctx, rest1, groups, commands);
    }

    const group = groups.find((entry) => entry.name === first);
    if (!group) {
      const names = [
        'login',
        'logout',
        'whoami',
        'auth',
        'api',
        'completion',
        ...groups.map((g) => g.name),
      ];
      const suggestion = closest(first, names);
      throw new UsageError(
        `Unknown command "${first}".`,
        suggestion
          ? `Did you mean "aranx ${suggestion}"?`
          : 'Run `aranx --help` to see the commands.',
      );
    }
    const action = word(1);
    if (!action) {
      io.stdout.write(groupHelp(group, commands, ctx.color, width));
      return globals.help ? ExitCode.ok : ExitCode.usage;
    }
    const rest2 = without(argv, positions.slice(0, 2));
    if (group.name === 'websites' && action === 'use') return await runWebsitesUse(ctx, rest2);

    const command = commands.find((entry) => entry.group === group.name && entry.action === action);
    if (!command) {
      const actions = commands
        .filter((entry) => entry.group === group.name)
        .map((entry) => entry.action);
      const suggestion = closest(action, actions);
      throw new UsageError(
        `Unknown action "${group.name} ${action}".`,
        suggestion
          ? `Did you mean "aranx ${group.name} ${suggestion}"?`
          : `Run \`aranx ${group.name} --help\`.`,
      );
    }
    if (command.ifMatch) {
      const getter = commands.find(
        (entry) => entry.path === command.path && entry.method === 'GET',
      );
      if (getter) commandHint = `aranx ${getter.group} ${getter.action}`;
    }
    return await runGenerated(ctx, command, rest2);
  } catch (error) {
    return reportError(ctx, error, { commandHint, commands });
  }
}
