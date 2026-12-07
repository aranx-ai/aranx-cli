/**
 * Rewrites spec descriptions for the CLI. The spec text is written for MCP tools: it names
 * tools (`update_keyword`) and parameters (`Pass websiteId and keywordId`). The CLI help names
 * commands (`aranx keywords update`), flags (`--status`), and positionals (`<keyword-id>`).
 */
import { replaceNames, toolCommands } from '../../src/core/cli-text.ts';
import type { CommandDef, GroupDef } from '../../src/types.ts';

/** The CLI form of each name the command takes: `--flag` or `<positional>`. */
function cliNames(command: CommandDef): Map<string, string> {
  const names = new Map<string, string>();
  for (const param of command.params) {
    const positional = param.in === 'path' && command.positionals.includes(param.name);
    names.set(param.name, positional ? `<${param.flag}>` : `--${param.flag}`);
  }
  for (const field of command.body?.fields ?? []) {
    if (!names.has(field.name)) names.set(field.name, `--${field.flag}`);
  }
  if (command.ifMatch) names.set('ifMatch', '--if-match');
  return names;
}

const IDENTIFIER = /(?<![\w.`<-])([A-Za-z][A-Za-z0-9]*)(?![\w`>-]|\.\w)/g;

/**
 * Rewrites one "Pass ..." clause: drops websiteId (`--website` or the default website fills
 * it), and turns each name the command takes into its flag or positional. A word after "the"
 * stays, since "the fields" is prose, not the flag.
 */
function rewritePassClause(
  clause: string,
  command: CommandDef,
  names: Map<string, string>,
): string | null {
  let text = clause;
  if (command.websiteScoped) {
    if (/^[Pp]ass websiteId$/.test(text)) return null;
    text = text.replace(/^([Pp]ass) websiteId(?:,| and) /, '$1 ');
    // "Pass articleId, and status" -> "Pass articleId and status"
    text = text.replace(/^([Pp]ass (?:(?! and )[^,])+), and /, '$1 and ');
  }
  // Leave `code spans` (command names) alone.
  return text
    .split(/(`[^`]*`)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(IDENTIFIER, (word: string, _name: string, offset: number) => {
            const cli = names.get(word);
            if (!cli || word === 'websiteId') return word;
            if (/\bthe $/.test(part.slice(Math.max(0, offset - 4), offset))) return word;
            return cli;
          }),
    )
    .join('');
}

/** One description in CLI terms. */
export function cliDescription(
  text: string,
  command: CommandDef,
  tools: ReadonlyMap<string, string>,
): string {
  if (!text) return text;
  const names = cliNames(command);
  let out = replaceNames(text, tools);

  // Cursor pages: the CLI follows them with --all.
  const cursor = command.params.find((param) => param.in === 'query' && param.name === 'cursor');
  if (cursor && command.pagination) {
    out = out.replace(
      /\b([Pp])ass nextCursor as cursor(?: for (?:more|the next page))?/g,
      (_match, p: string) =>
        `${p === 'P' ? 'Use' : 'use'} --all, or pass nextCursor as --${cursor.flag}`,
    );
  }
  const dryRun = command.body?.fields.find((field) => field.name === 'dryRun');
  if (dryRun) out = out.replace(/\bdryRun true\b/g, `--${dryRun.flag}`);
  out = out.replace(/(?<![\w.`-])ifMatch(?![\w`-])/g, '--if-match');

  // "Pass ..." up to the end of the sentence.
  out = out.replace(
    /(^|(?<=[.:;] ))([Pp]ass (?:[^.]|\.(?=\S))*?)(?=\.(?:\s|$))(\.\s*)?/g,
    (_match, start: string, clause: string, end: string | undefined) => {
      const rewritten = rewritePassClause(clause, command, names);
      return rewritten === null ? start : `${start}${rewritten}${end ?? ''}`;
    },
  );

  // MCP wording.
  out = out
    .replace(/^Call this first\.\s*/, '')
    .replace(/\bevery other tool\b/g, 'every other command')
    .replace(/\bevery website tool\b/g, 'every website command');
  return out.replace(/\s{2,}/g, ' ').trim();
}

/** Rewrites the summary, description, and flag descriptions of every command in place. */
export function rewriteForCli(commands: CommandDef[], groups: GroupDef[]): void {
  const tools = toolCommands(commands);
  for (const command of commands) {
    const fix = (text: string) => cliDescription(text, command, tools);
    command.summary = fix(command.summary);
    command.description = fix(command.description);
    for (const param of command.params) {
      if (param.description) param.description = fix(param.description);
    }
    for (const field of command.body?.fields ?? []) {
      if (field.description) field.description = fix(field.description);
    }
  }
  for (const group of groups) {
    if (group.description) group.description = replaceNames(group.description, tools);
  }
}
