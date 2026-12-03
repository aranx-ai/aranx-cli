import type { FlagSpec } from '../core/args.ts';
import type { CommandDef } from '../types.ts';

export const COMMON_COMMAND_FLAGS = {
  website: {
    name: 'website',
    type: 'string',
    valueName: 'id|url|name',
    description:
      'Website to act on (default: `aranx websites use`, ARANX_WEBSITE, or your only website)',
  },
  data: {
    name: 'data',
    type: 'string',
    valueName: 'json|@file|-',
    description: 'Request body as JSON, a file, or stdin',
  },
  all: { name: 'all', type: 'boolean', description: 'Follow every page' },
  yes: { name: 'yes', short: 'y', type: 'boolean', description: 'Skip the confirmation prompt' },
  ifMatch: {
    name: 'if-match',
    type: 'string',
    valueName: 'etag',
    description: 'ETag from a get; the change fails with 412 if the resource changed since',
  },
  idempotencyKey: {
    name: 'idempotency-key',
    type: 'string',
    valueName: 'key',
    description: 'Idempotency-Key for this write (default: a new UUID, reused on retries)',
  },
} satisfies Record<string, FlagSpec>;

/** The flags of one generated command, in three groups for help. */
export function commandFlags(command: CommandDef): {
  params: FlagSpec[];
  body: FlagSpec[];
  common: FlagSpec[];
} {
  const params: FlagSpec[] = command.params.map((param) => ({
    name: param.flag,
    type: param.type,
    items: param.items,
    enum: param.enum,
    nullable: param.nullable,
    required: param.required && param.in !== 'path',
    description:
      param.in === 'path'
        ? `${param.description ?? ''} Also the positional argument <${param.flag}>.`.trim()
        : param.default !== undefined
          ? `${param.description ?? ''} Default: ${JSON.stringify(param.default)}.`.trim()
          : param.description,
  }));
  const body: FlagSpec[] = (command.body?.fields ?? []).map((field) => ({
    name: field.flag,
    type: field.type,
    items: field.items,
    enum: field.enum,
    nullable: field.nullable,
    required: field.required,
    description: field.description,
  }));
  const common: FlagSpec[] = [];
  if (command.websiteScoped) common.push(COMMON_COMMAND_FLAGS.website);
  if (command.body) common.push(COMMON_COMMAND_FLAGS.data);
  if (command.pagination === 'cursor') common.push(COMMON_COMMAND_FLAGS.all);
  if (command.ifMatch) common.push(COMMON_COMMAND_FLAGS.ifMatch);
  if (command.method !== 'GET') common.push(COMMON_COMMAND_FLAGS.idempotencyKey);
  if (command.access === 'danger') common.push(COMMON_COMMAND_FLAGS.yes);
  return { params, body, common };
}

export function allFlags(command: CommandDef): FlagSpec[] {
  const { params, body, common } = commandFlags(command);
  return [...params, ...body, ...common];
}

export function usageLine(command: CommandDef): string {
  const positionals = command.positionals
    .map(
      (name) =>
        command.params.find((param) => param.name === name && param.in === 'path')?.flag ?? name,
    )
    .map((name) => `<${name}>`);
  return ['aranx', command.group, command.action, ...positionals, '[flags]'].join(' ');
}

/** Top-level body fields that only --data can set (objects and mixed types). */
export function dataOnlyFields(command: CommandDef): string[] {
  const schema = command.body?.schema as { properties?: Record<string, unknown> } | undefined;
  if (!schema?.properties) return [];
  const covered = new Set(command.body!.fields.map((field) => field.name));
  return Object.keys(schema.properties).filter((name) => !covered.has(name));
}
