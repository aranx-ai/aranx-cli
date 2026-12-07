import type { CommandOverride } from '../../src/overrides.ts';
import {
  type Access,
  type BodyDef,
  type BodyFieldDef,
  type CommandDef,
  DEFAULT_CURSOR_PAGINATION,
  type FlagType,
  type GroupDef,
  type HttpMethod,
  type Pagination,
  type ParamDef,
  type ScalarType,
} from '../../src/types.ts';
import { HTTP_METHODS, isResourceOperation } from './filter.ts';
import { deriveAction, groupFromTag, kebab, scopedSegments } from './naming.ts';
import { deref, inlineRefs, isObject, type JsonObject } from './refs.ts';
import { rewriteForCli } from './text.ts';

/** Flags every command has. A parameter or body field with the same name gets a prefix. */
export const RESERVED_FLAGS = new Set([
  'help',
  'json',
  'debug',
  'profile',
  'api-url',
  'website',
  'data',
  'all',
  'yes',
  'if-match',
  'idempotency-key',
  'version',
  'no-color',
]);

/** Top-level command names the CLI defines by hand. A generated group may not use them. */
export const BUILTIN_COMMANDS = new Set([
  'login',
  'logout',
  'whoami',
  'auth',
  'api',
  'completion',
  'help',
]);

/** Actions the CLI adds by hand to a generated group. */
export const BUILTIN_ACTIONS: Record<string, readonly string[]> = { websites: ['use'] };

/** Header parameters the CLI fills from global flags. */
const MANAGED_HEADERS = new Set(['idempotency-key', 'if-match']);

const SCALARS = new Set<ScalarType>(['string', 'integer', 'number', 'boolean']);

export class GenerateError extends Error {}

/** Classifies a schema as a flag type, or returns null when only --data can carry it. */
export function flagTypeOf(spec: unknown, rawSchema: unknown): FlagType | null {
  const schema = deref<JsonObject>(spec, rawSchema);
  if (!isObject(schema)) return null;

  const variants = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined;
  if (Array.isArray(variants)) {
    const resolved = variants.map((variant) => deref<JsonObject>(spec, variant));
    const nonNull = resolved.filter((variant) => !(isObject(variant) && variant.type === 'null'));
    const nullable = nonNull.length < resolved.length;
    if (nonNull.length === 1) {
      const inner = flagTypeOf(spec, nonNull[0]);
      return inner ? { ...inner, nullable: nullable || inner.nullable } : null;
    }
    return null;
  }

  let type = schema.type;
  let nullable = false;
  if (Array.isArray(type)) {
    const nonNull = type.filter((entry) => entry !== 'null');
    nullable = nonNull.length < type.length;
    if (nonNull.length !== 1) return null;
    type = nonNull[0];
  }
  if (type === undefined && 'const' in schema) {
    type = typeof schema.const === 'number' ? 'number' : typeof schema.const;
  }
  if (type === undefined && Array.isArray(schema.enum)) type = 'string';

  const enumValues = Array.isArray(schema.enum)
    ? (schema.enum.filter((value) => value !== null) as (string | number | boolean)[])
    : 'const' in schema && schema.const !== null && typeof schema.const !== 'object'
      ? [schema.const as string | number | boolean]
      : undefined;

  if (typeof type === 'string' && SCALARS.has(type as ScalarType)) {
    const out: FlagType = { type: type as ScalarType };
    if (enumValues) out.enum = enumValues;
    if (nullable) out.nullable = true;
    if (typeof schema.format === 'string') out.format = schema.format;
    return out;
  }
  if (type === 'array') {
    const items = flagTypeOf(spec, schema.items);
    if (!items || items.type === 'array') return null;
    const out: FlagType = { type: 'array', items: items.type };
    if (items.enum) out.enum = items.enum;
    if (nullable) out.nullable = true;
    return out;
  }
  return null;
}

function describe(spec: unknown, param: JsonObject): string | undefined {
  if (typeof param.description === 'string') return param.description;
  const schema = deref<JsonObject>(spec, param.schema);
  return isObject(schema) && typeof schema.description === 'string'
    ? schema.description
    : undefined;
}

function mergedParameters(
  spec: unknown,
  pathItem: JsonObject,
  operation: JsonObject,
): JsonObject[] {
  const byKey = new Map<string, JsonObject>();
  const add = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const param = deref<JsonObject>(spec, raw);
      if (!isObject(param) || typeof param.name !== 'string' || typeof param.in !== 'string') {
        continue;
      }
      byKey.set(`${param.in}:${param.name.toLowerCase()}`, param);
    }
  };
  add(pathItem.parameters);
  add(operation.parameters);
  return [...byKey.values()];
}

function successResponses(spec: unknown, operation: JsonObject): JsonObject[] {
  const responses = isObject(operation.responses) ? operation.responses : {};
  return Object.entries(responses)
    .filter(([status]) => /^2/.test(status))
    .map(([, response]) => deref<JsonObject>(spec, response))
    .filter(isObject);
}

function jsonSchemaOf(spec: unknown, response: JsonObject): JsonObject | null {
  const content = isObject(response.content) ? response.content : {};
  for (const [type, media] of Object.entries(content)) {
    if (!/json/.test(type) || !isObject(media)) continue;
    const schema = deref<JsonObject>(spec, media.schema);
    if (isObject(schema)) return schema;
  }
  return null;
}

function propertiesOf(spec: unknown, schema: JsonObject | null): Record<string, JsonObject> {
  if (!schema) return {};
  const out: Record<string, JsonObject> = {};
  const merge = (node: unknown) => {
    const resolved = deref<JsonObject>(spec, node);
    if (!isObject(resolved)) return;
    if (isObject(resolved.properties)) {
      for (const [key, value] of Object.entries(resolved.properties)) {
        out[key] = deref<JsonObject>(spec, value);
      }
    }
    if (Array.isArray(resolved.allOf)) for (const part of resolved.allOf) merge(part);
  };
  merge(schema);
  return out;
}

function optionalString(
  value: JsonObject,
  key: string,
  where: string,
  fallback?: string,
): string | undefined {
  const field = value[key];
  if (field === undefined) return fallback;
  if (typeof field !== 'string' || field === '') {
    throw new GenerateError(`${where}: x-pagination.${key} must be a non-empty string.`);
  }
  return field;
}

function requiredString(value: JsonObject, key: string, where: string, fallback?: string): string {
  const field = optionalString(value, key, where, fallback);
  if (field === undefined) throw new GenerateError(`${where}: x-pagination.${key} is missing.`);
  return field;
}

/** Reads the object form of `x-pagination`. Throws on a shape the CLI cannot follow. */
export function paginationFromExtension(
  value: JsonObject,
  params: JsonObject[],
  where: string,
): Pagination {
  let pagination: Pagination;
  if (value.style === 'cursor') {
    const limitParam = optionalString(value, 'limitParam', where);
    const hasMoreField = optionalString(value, 'hasMoreField', where);
    pagination = {
      style: 'cursor',
      cursorParam: requiredString(value, 'cursorParam', where, 'cursor'),
      ...(limitParam && { limitParam }),
      nextCursorField: requiredString(value, 'nextCursorField', where),
      ...(hasMoreField && { hasMoreField }),
      itemsField: requiredString(value, 'itemsField', where, 'data'),
    };
  } else if (value.style === 'page') {
    const pageField = optionalString(value, 'pageField', where);
    const pageSizeField = optionalString(value, 'pageSizeField', where);
    pagination = {
      style: 'page',
      pageParam: requiredString(value, 'pageParam', where, 'page'),
      ...(pageField && { pageField }),
      ...(pageSizeField && { pageSizeField }),
      totalField: requiredString(value, 'totalField', where),
      itemsField: requiredString(value, 'itemsField', where),
    };
  } else {
    throw new GenerateError(
      `${where}: x-pagination.style ${JSON.stringify(value.style)} is not "cursor" or "page".`,
    );
  }
  const param = pagination.style === 'cursor' ? pagination.cursorParam : pagination.pageParam;
  if (!params.some((entry) => entry.in === 'query' && entry.name === param)) {
    throw new GenerateError(
      `${where}: x-pagination names the query parameter "${param}", which the operation does not have.`,
    );
  }
  return pagination;
}

/**
 * Pagination of an operation, in this order: the object form of `x-pagination`, the string
 * `x-pagination: cursor`, or a `cursor` query parameter with the `{ data, nextCursor, hasMore }`
 * envelope. Returns undefined when the operation has no pages.
 */
export function detectPagination(
  spec: unknown,
  operation: JsonObject,
  params: JsonObject[],
  where = String(operation.operationId ?? 'operation'),
): Pagination | undefined {
  const declared = operation['x-pagination'];
  if (isObject(declared)) return paginationFromExtension(declared, params, where);
  if (declared === 'cursor') return { ...DEFAULT_CURSOR_PAGINATION };
  if (declared !== undefined) return undefined;
  const hasCursor = params.some((param) => param.in === 'query' && param.name === 'cursor');
  if (!hasCursor) return undefined;
  for (const response of successResponses(spec, operation)) {
    const props = propertiesOf(spec, jsonSchemaOf(spec, response));
    if ('data' in props && 'nextCursor' in props && 'hasMore' in props) {
      return { ...DEFAULT_CURSOR_PAGINATION };
    }
  }
  return undefined;
}

function isArraySchema(schema: JsonObject | undefined): boolean {
  if (!schema) return false;
  return schema.type === 'array' || (Array.isArray(schema.type) && schema.type.includes('array'));
}

/**
 * The response is a list: a `data` array, or an array named after the last path segment
 * (`GET /competitors` returning `{ competitors: [...] }`).
 */
function isListResponse(spec: unknown, operation: JsonObject, path: string): boolean {
  const last = path.split('/').filter(Boolean).pop() ?? '';
  const named = last.startsWith('{')
    ? null
    : last.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
  for (const response of successResponses(spec, operation)) {
    const props = propertiesOf(spec, jsonSchemaOf(spec, response));
    if (isArraySchema(props.data)) return true;
    if (named && isArraySchema(props[named])) return true;
  }
  return false;
}

function hasEtag(spec: unknown, operation: JsonObject): boolean {
  return successResponses(spec, operation).some((response) => {
    const headers = isObject(response.headers) ? response.headers : {};
    return Object.keys(headers).some((name) => name.toLowerCase() === 'etag');
  });
}

function buildBody(
  spec: unknown,
  operation: JsonObject,
  takenFlags: Set<string>,
): BodyDef | undefined {
  const requestBody = deref<JsonObject>(spec, operation.requestBody);
  if (!isObject(requestBody) || !isObject(requestBody.content)) return undefined;
  const entries = Object.entries(requestBody.content);
  const json = entries.find(([type]) => /json/.test(type)) ?? entries[0];
  if (!json) return undefined;
  const [contentType, media] = json;
  const schema = isObject(media) ? inlineRefs(spec, media.schema ?? {}) : {};

  const fields: BodyFieldDef[] = [];
  const resolved = isObject(schema) ? schema : {};
  const requiredFields = Array.isArray(resolved.required)
    ? resolved.required.filter((name): name is string => typeof name === 'string')
    : [];
  const props = propertiesOf(spec, resolved);
  for (const [name, propSchema] of Object.entries(props)) {
    const type = flagTypeOf(spec, propSchema);
    if (!type) continue;
    let flag = kebab(name);
    if (takenFlags.has(flag)) flag = `body-${flag}`;
    if (takenFlags.has(flag)) continue;
    takenFlags.add(flag);
    const field: BodyFieldDef = { name, flag, required: requiredFields.includes(name), ...type };
    if (typeof propSchema.description === 'string') field.description = propSchema.description;
    fields.push(field);
  }

  return {
    required: requestBody.required === true,
    contentType,
    schema,
    requiredFields,
    fields,
  };
}

const ACTION_ORDER = ['list', 'get', 'create', 'update', 'delete'];

function compareCommands(a: CommandDef, b: CommandDef): number {
  if (a.group !== b.group) return a.group.localeCompare(b.group);
  const ai = ACTION_ORDER.indexOf(a.action);
  const bi = ACTION_ORDER.indexOf(b.action);
  if (ai !== bi) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  return a.action.localeCompare(b.action);
}

export interface BuildResult {
  commands: CommandDef[];
  groups: GroupDef[];
}

/** Builds the command table. Throws GenerateError on a name collision. */
export function buildCommands(
  spec: JsonObject,
  overrides: Record<string, CommandOverride> = {},
): BuildResult {
  const commands: CommandDef[] = [];
  const tagDescriptions = new Map<string, string | undefined>();
  if (Array.isArray(spec.tags)) {
    for (const tag of spec.tags) {
      if (isObject(tag) && typeof tag.name === 'string') {
        tagDescriptions.set(
          tag.name,
          typeof tag.description === 'string' ? tag.description : undefined,
        );
      }
    }
  }
  const groupTags = new Map<string, string>();
  const paths = isObject(spec.paths) ? spec.paths : {};

  for (const [path, rawItem] of Object.entries(paths)) {
    const pathItem = deref<JsonObject>(spec, rawItem);
    if (!isObject(pathItem)) continue;
    const siblingMethods = HTTP_METHODS.filter((method) => isObject(pathItem[method])).map((m) =>
      m.toUpperCase(),
    );

    for (const methodKey of HTTP_METHODS) {
      const operation = pathItem[methodKey];
      if (!isObject(operation) || !isResourceOperation(operation)) continue;
      const method = methodKey.toUpperCase() as HttpMethod;
      const operationId =
        typeof operation.operationId === 'string' ? operation.operationId : `${method} ${path}`;
      const override = overrides[operationId] ?? overrides[`${method} ${path}`] ?? {};
      const tag =
        Array.isArray(operation.tags) && typeof operation.tags[0] === 'string'
          ? operation.tags[0]
          : 'Other';

      const params = mergedParameters(spec, pathItem, operation);
      const pagination = detectPagination(spec, operation, params, operationId);
      const { websiteScoped } = scopedSegments(path);
      const group = override.group ?? groupFromTag(tag);
      if (!groupTags.has(group)) groupTags.set(group, tag);
      const action =
        override.action ??
        deriveAction({
          method,
          path,
          group: groupFromTag(tag),
          listLike: pagination !== undefined || isListResponse(spec, operation, path),
          siblingMethods,
        });

      const taken = new Set(RESERVED_FLAGS);
      const paramDefs: ParamDef[] = [];
      let ifMatch = false;
      let idempotencyKey = false;
      for (const param of params) {
        const name = param.name as string;
        const location = param.in as string;
        if (location === 'cookie') continue;
        if (location === 'path' && name === 'websiteId' && websiteScoped) continue;
        if (location === 'header' && MANAGED_HEADERS.has(name.toLowerCase())) {
          if (name.toLowerCase() === 'if-match') ifMatch = true;
          else idempotencyKey = true;
          continue;
        }
        const type = flagTypeOf(spec, param.schema) ?? { type: 'string' as const };
        let flag = kebab(name);
        if (taken.has(flag)) flag = `${location}-${flag}`;
        if (taken.has(flag)) {
          throw new GenerateError(`${operationId}: two parameters map to the flag --${flag}`);
        }
        taken.add(flag);
        const def: ParamDef = {
          name,
          in: location as ParamDef['in'],
          flag,
          required: location === 'path' || param.required === true,
          ...type,
        };
        const description = describe(spec, param);
        if (description) def.description = description;
        const schema = deref<JsonObject>(spec, param.schema);
        if (isObject(schema) && schema.default !== undefined) def.default = schema.default;
        paramDefs.push(def);
      }

      const positionals = [...path.matchAll(/\{([^}]+)\}/g)]
        .map((match) => match[1]!)
        .filter((name) => !(name === 'websiteId' && websiteScoped));

      const command: CommandDef = {
        operationId,
        group,
        action,
        method,
        path,
        summary: typeof operation.summary === 'string' ? operation.summary : '',
        description: typeof operation.description === 'string' ? operation.description : '',
        access: operation['x-access'] as Access,
        websiteScoped,
        positionals,
        params: paramDefs,
        ifMatch,
        idempotencyKey,
        etag: hasEtag(spec, operation),
      };
      if (pagination) command.pagination = pagination;
      if (typeof operation['x-operation'] === 'string')
        command.operation = operation['x-operation'];
      if (typeof operation['x-mcp-tool'] === 'string') command.mcpTool = operation['x-mcp-tool'];
      const body = buildBody(spec, operation, taken);
      if (body) command.body = body;
      if (override.raw) command.raw = override.raw;
      if (override.hidden) command.hidden = true;
      commands.push(command);
    }
  }

  checkCollisions(commands);
  commands.sort(compareCommands);

  const groups: GroupDef[] = [...groupTags.entries()]
    .map(([name, tag]) => {
      const def: GroupDef = { name, tag };
      const description = tagDescriptions.get(tag);
      if (description) def.description = description;
      return def;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  rewriteForCli(commands, groups);
  return { commands, groups };
}

export function checkCollisions(commands: readonly CommandDef[]): void {
  const problems: string[] = [];
  const seen = new Map<string, CommandDef>();
  for (const command of commands) {
    if (BUILTIN_COMMANDS.has(command.group)) {
      problems.push(
        `"${command.group}" (${command.operationId}) is a built-in command. Set another group in src/overrides.ts.`,
      );
    }
    if (BUILTIN_ACTIONS[command.group]?.includes(command.action)) {
      problems.push(
        `"${command.group} ${command.action}" (${command.operationId}) is a built-in command. Set another action in src/overrides.ts.`,
      );
    }
    if (!/^[a-z][a-z0-9-]*$/.test(command.group) || !/^[a-z][a-z0-9-]*$/.test(command.action)) {
      problems.push(
        `"${command.group} ${command.action}" (${command.operationId}) is not a valid command name.`,
      );
    }
    const key = `${command.group} ${command.action}`;
    const other = seen.get(key);
    if (other) {
      problems.push(
        `"aranx ${key}" names two operations: ${other.operationId} (${other.method} ${other.path}) and ${command.operationId} (${command.method} ${command.path}). Add an entry for one of them to src/overrides.ts.`,
      );
    } else {
      seen.set(key, command);
    }
  }
  if (problems.length > 0) {
    throw new GenerateError(`Command name problems:\n- ${problems.join('\n- ')}`);
  }
}
