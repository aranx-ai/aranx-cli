import { GLOBAL_FLAGS } from '../core/args.ts';
import type { Context } from '../core/context.ts';
import { ExitCode, UsageError } from '../core/errors.ts';
import type { CommandDef, GroupDef } from '../types.ts';
import { allFlags } from './flags.ts';

interface Tree {
  top: string[];
  actions: Map<string, string[]>;
  flags: Map<string, string[]>;
}

const BUILTIN_TOP = ['login', 'logout', 'whoami', 'auth', 'api', 'completion', 'help'];

function tree(groups: readonly GroupDef[], commands: readonly CommandDef[]): Tree {
  const actions = new Map<string, string[]>();
  const flags = new Map<string, string[]>();
  const globals = GLOBAL_FLAGS.filter((flag) => !flag.hidden).map((flag) => `--${flag.name}`);
  for (const group of groups) actions.set(group.name, []);
  for (const command of commands) {
    if (command.hidden) continue;
    actions.get(command.group)?.push(command.action);
    flags.set(`${command.group} ${command.action}`, [
      ...allFlags(command).map((flag) => `--${flag.name}`),
      ...globals,
    ]);
  }
  actions.get('websites')?.push('use');
  actions.set('auth', ['status']);
  actions.set('completion', ['bash', 'zsh', 'fish']);
  flags.set('login', ['--with-token', '--read-only', '--no-browser', ...globals]);
  flags.set('api', [
    '--data',
    '--query',
    '--header',
    '--website',
    '--all',
    '--if-match',
    '--idempotency-key',
    ...globals,
  ]);
  return { top: [...BUILTIN_TOP, ...groups.map((group) => group.name)], actions, flags };
}

export function bashScript(groups: readonly GroupDef[], commands: readonly CommandDef[]): string {
  const t = tree(groups, commands);
  const actionCases = [...t.actions.entries()]
    .map(
      ([group, list]) =>
        `      ${group}) COMPREPLY=($(compgen -W "${list.join(' ')}" -- "$cur")) ;;`,
    )
    .join('\n');
  const flagCases = [...t.flags.entries()]
    .map(([key, list]) => `    "${key}") opts="${list.join(' ')}" ;;`)
    .join('\n');
  return `# aranx bash completion. Add to ~/.bashrc:  eval "$(aranx completion bash)"
_aranx() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  local words=()
  local w
  for w in "\${COMP_WORDS[@]:1:COMP_CWORD-1}"; do
    case "$w" in -*) ;; *) words+=("$w") ;; esac
  done
  if [[ "$cur" != -* ]]; then
    if [[ \${#words[@]} -eq 0 ]]; then
      COMPREPLY=($(compgen -W "${t.top.join(' ')}" -- "$cur"))
      return
    fi
    if [[ \${#words[@]} -eq 1 ]]; then
      case "\${words[0]}" in
${actionCases}
      esac
      return
    fi
  fi
  local key="\${words[0]} \${words[1]}"
  [[ \${#words[@]} -eq 1 ]] && key="\${words[0]}"
  local opts=""
  case "$key" in
${flagCases}
  esac
  COMPREPLY=($(compgen -W "$opts" -- "$cur"))
}
complete -F _aranx aranx
`;
}

export function zshScript(groups: readonly GroupDef[], commands: readonly CommandDef[]): string {
  return `# aranx zsh completion. Add to ~/.zshrc:  eval "$(aranx completion zsh)"
autoload -U +X bashcompinit && bashcompinit
${bashScript(groups, commands).split('\n').slice(1).join('\n')}`;
}

export function fishScript(groups: readonly GroupDef[], commands: readonly CommandDef[]): string {
  const t = tree(groups, commands);
  const lines = [
    '# aranx fish completion. Save as ~/.config/fish/completions/aranx.fish',
    'complete -c aranx -f',
    `complete -c aranx -n '__fish_use_subcommand' -a '${t.top.join(' ')}'`,
  ];
  for (const [group, list] of t.actions) {
    lines.push(
      `complete -c aranx -n '__fish_seen_subcommand_from ${group}; and not __fish_seen_subcommand_from ${list.join(' ')}' -a '${list.join(' ')}'`,
    );
  }
  for (const [key, list] of t.flags) {
    const [group, action] = key.split(' ');
    const condition = action
      ? `__fish_seen_subcommand_from ${group}; and __fish_seen_subcommand_from ${action}`
      : `__fish_seen_subcommand_from ${group}`;
    for (const flag of new Set(list))
      lines.push(`complete -c aranx -n '${condition}' -l ${flag.slice(2)}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function runCompletion(
  ctx: Context,
  argv: string[],
  groups: readonly GroupDef[],
  commands: readonly CommandDef[],
): Promise<number> {
  const shell = argv.find((arg) => !arg.startsWith('-'));
  const wantsHelp = argv.includes('--help') || argv.includes('-h');
  if (!shell || wantsHelp) {
    ctx.io.stdout.write(
      'Print a shell completion script.\n\nUsage\n  aranx completion bash|zsh|fish\n\nExamples\n  eval "$(aranx completion bash)"      # in ~/.bashrc\n  eval "$(aranx completion zsh)"       # in ~/.zshrc\n  aranx completion fish > ~/.config/fish/completions/aranx.fish\n',
    );
    return wantsHelp ? ExitCode.ok : ExitCode.usage;
  }
  const scripts: Record<string, () => string> = {
    bash: () => bashScript(groups, commands),
    zsh: () => zshScript(groups, commands),
    fish: () => fishScript(groups, commands),
  };
  const make = scripts[shell];
  if (!make) throw new UsageError(`Unknown shell "${shell}". Use bash, zsh, or fish.`);
  ctx.io.stdout.write(make());
  return ExitCode.ok;
}
