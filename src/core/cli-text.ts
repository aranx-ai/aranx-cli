import type { CommandDef } from '../types.ts';

/** `create_keyword` -> "aranx keywords create", for every command with an MCP tool name. */
export function toolCommands(commands: readonly CommandDef[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const command of commands) {
    if (command.mcpTool) map.set(command.mcpTool, `aranx ${command.group} ${command.action}`);
  }
  return map;
}

/** `public.keywords.create` -> "aranx keywords create", for every command with an operation name. */
export function operationCommands(commands: readonly CommandDef[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const command of commands) {
    if (command.operation) map.set(command.operation, `aranx ${command.group} ${command.action}`);
  }
  return map;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replaces whole-word names from `names` with their CLI command in backticks. "call <tool>"
 * becomes "run `aranx ...`". A name inside a longer identifier or a dotted path is left alone.
 */
export function replaceNames(text: string, names: ReadonlyMap<string, string>): string {
  if (names.size === 0 || !text) return text;
  const alternatives = [...names.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  const pattern = new RegExp(
    `(\\b[Cc]all )?(?<![\\w.\`-])(${alternatives})(?![\\w\`-]|\\.\\w)`,
    'g',
  );
  return text.replace(pattern, (_match, call: string | undefined, name: string) => {
    const command = `\`${names.get(name)}\``;
    if (!call) return command;
    return `${call[0] === 'C' ? 'Run' : 'run'} ${command}`;
  });
}
