import { type FlagSpec, GLOBAL_FLAGS } from '../core/args.ts';
import { colors } from '../core/output.ts';
import type { CommandDef, GroupDef } from '../types.ts';
import { commandFlags, dataOnlyFields, usageLine } from './flags.ts';

export interface BuiltinHelp {
  name: string;
  summary: string;
}

export const BUILTIN_HELP: BuiltinHelp[] = [
  {
    name: 'login',
    summary: 'Log in with OAuth in the browser, or store a personal key (--with-token)',
  },
  { name: 'logout', summary: 'Revoke the login and delete stored credentials' },
  { name: 'whoami', summary: 'Show the user, organization, credential, and websites' },
  { name: 'auth status', summary: 'Show where the credential comes from and when it expires' },
  { name: 'websites use', summary: 'Set the default website of the profile' },
  { name: 'api', summary: 'Call any API path with authentication applied' },
  { name: 'completion', summary: 'Print a shell completion script (bash, zsh, fish)' },
];

/** Help wraps at the terminal width, up to 100 columns, and at 100 when the width is unknown. */
export function helpWidth(out: { columns?: number }): number {
  return out.columns && out.columns > 0 ? Math.min(out.columns, 100) : 100;
}

/** Wraps text to `width` columns with an indent on every line. */
export function wrap(text: string, width: number, indent = ''): string {
  const out: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    // A `code span` (a command name) stays on one line.
    const words =
      paragraph
        .replace(/\s+/g, ' ')
        .trim()
        .match(/(?:`[^`]*`|\S)+/g) ?? [];
    let line = '';
    for (const word of words) {
      if (line && indent.length + line.length + 1 + word.length > width) {
        out.push(indent + line);
        line = word;
      } else {
        line = line ? `${line} ${word}` : word;
      }
    }
    if (line) out.push(indent + line);
    out.push('');
  }
  out.pop();
  return out.join('\n');
}

function accessTag(access: CommandDef['access']): string {
  if (access === 'write') return ' [needs write access]';
  if (access === 'danger') return ' [needs write access, asks to confirm]';
  return '';
}

function flagLine(flag: FlagSpec): [string, string] {
  let left = flag.short ? `-${flag.short}, --${flag.name}` : `    --${flag.name}`;
  if (flag.type !== 'boolean') {
    const valueName =
      flag.valueName ??
      (flag.type === 'array'
        ? `${flag.items ?? 'string'}[]`
        : flag.type === 'string'
          ? 'string'
          : flag.type);
    left += ` <${valueName}>`;
  }
  const notes: string[] = [];
  if (flag.required) notes.push('required');
  if (flag.enum) notes.push(`one of: ${flag.enum.join(', ')}`);
  if (flag.nullable) notes.push('"null" clears');
  const description = [
    flag.description?.replace(/\s+/g, ' ').trim(),
    notes.length ? `(${notes.join('; ')})` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return [left, description];
}

function flagTable(flags: readonly FlagSpec[], width: number): string {
  const visible = flags.filter((flag) => !flag.hidden);
  const lines = visible.map(flagLine);
  const leftWidth = Math.min(40, Math.max(...lines.map(([left]) => left.length)));
  return lines
    .map(([left, description]) => {
      if (!description) return `  ${left}`;
      const pad = ' '.repeat(leftWidth + 4);
      const wrapped = wrap(description, width, pad).trimStart();
      return left.length > leftWidth
        ? `  ${left}\n${pad}${wrapped}`
        : `  ${left.padEnd(leftWidth)}  ${wrapped}`;
    })
    .join('\n');
}

function actionsOf(group: string, commands: readonly CommandDef[]): CommandDef[] {
  return commands.filter((command) => command.group === group && !command.hidden);
}

export function rootHelp(
  groups: readonly GroupDef[],
  commands: readonly CommandDef[],
  color: boolean,
  width = 100,
): string {
  const c = colors(color);
  const groupRows = groups
    .filter((group) => actionsOf(group.name, commands).length > 0)
    .map((group) => {
      const actions = actionsOf(group.name, commands).map((command) => command.action);
      if (group.name === 'websites') actions.push('use');
      return [group.name, actions.join(', ')] as const;
    });
  const nameWidth = Math.max(
    ...groupRows.map(([name]) => name.length),
    ...BUILTIN_HELP.map((b) => b.name.length),
  );
  const row = (name: string, text: string) =>
    `  ${name.padEnd(nameWidth)}  ${wrap(text, width, ' '.repeat(nameWidth + 4)).trimStart()}`;
  return [
    'Command-line client for the Aranx API.',
    '',
    c.bold('Usage'),
    '  aranx <group> <action> [flags]',
    '  aranx <command> [flags]',
    '',
    c.bold('Commands'),
    ...BUILTIN_HELP.map((builtin) => row(builtin.name, builtin.summary)),
    '',
    c.bold('API groups'),
    ...groupRows.map(([name, actions]) => row(name, actions)),
    '',
    c.bold('Global flags'),
    flagTable(GLOBAL_FLAGS, width),
    '',
    'Run `aranx <group> --help` for the actions of a group.',
    'Docs: https://docs.aranx.com/api-reference/introduction',
    '',
  ].join('\n');
}

export function groupHelp(
  group: GroupDef,
  commands: readonly CommandDef[],
  color: boolean,
  width = 100,
): string {
  const c = colors(color);
  const actions = actionsOf(group.name, commands);
  const rows: Array<[string, string]> = actions.map((command) => [
    command.action,
    `${command.summary || `${command.method} ${command.path}`}${accessTag(command.access)}`,
  ]);
  if (group.name === 'websites') rows.push(['use', 'Set the default website of the profile']);
  const nameWidth = Math.max(...rows.map(([name]) => name.length));
  const lines = [
    ...(group.description ? [wrap(group.description, width), ''] : []),
    c.bold('Usage'),
    `  aranx ${group.name} <action> [flags]`,
    '',
    c.bold('Actions'),
    ...rows.map(
      ([name, text]) =>
        `  ${name.padEnd(nameWidth)}  ${wrap(text, width, ' '.repeat(nameWidth + 4)).trimStart()}`,
    ),
    '',
    `Run \`aranx ${group.name} <action> --help\` for its flags.`,
    '',
  ];
  return lines.join('\n');
}

export function commandHelp(command: CommandDef, color: boolean, width = 100): string {
  const c = colors(color);
  const { params, body, common } = commandFlags(command);
  const lines = [
    `${command.summary}${accessTag(command.access)}`.trim(),
    '',
    c.bold('Usage'),
    `  ${usageLine(command)}`,
    '',
  ];
  if (command.description) lines.push(wrap(command.description, width), '');
  if (params.length > 0) lines.push(c.bold('Parameters'), flagTable(params, width), '');
  if (body.length > 0) lines.push(c.bold('Body fields'), flagTable(body, width), '');
  lines.push(c.bold('Flags'), flagTable(common, width), '');
  lines.push(c.bold('Global flags'), flagTable(GLOBAL_FLAGS, width), '');
  const notes: string[] = [];
  const dataOnly = dataOnlyFields(command);
  if (dataOnly.length > 0) notes.push(`Set with --data only: ${dataOnly.join(', ')}.`);
  if (command.body) {
    notes.push(
      'Body: --data takes JSON, @file.json, or - for stdin. Body field flags override --data. A string field flag also takes @file, or @- for stdin.',
    );
  }
  if (command.etag)
    notes.push('The output shows the ETag. Pass it as --if-match to a later change.');
  if (command.pagination)
    notes.push('--all follows every page. With --json it prints one item per line.');
  notes.push(`API: ${command.method} ${command.path}`);
  lines.push(c.bold('Notes'), ...notes.map((note) => wrap(note, width, '  ')), '');
  return lines.join('\n');
}
