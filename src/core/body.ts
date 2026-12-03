import { readFile } from 'node:fs/promises';
import type { BodyDef } from '../types.ts';
import type { Io } from './context.ts';
import { UsageError } from './errors.ts';

/**
 * Reads the --data value: inline JSON, `@file.json`, or `-` for stdin.
 */
export async function readDataArg(raw: string, io: Pick<Io, 'readStdin'>): Promise<unknown> {
  let text: string;
  let source: string;
  if (raw === '-') {
    text = await io.readStdin();
    source = 'stdin';
  } else if (raw.startsWith('@')) {
    const file = raw.slice(1);
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      throw new UsageError(`Cannot read --data file ${file}: ${(error as Error).message}`);
    }
    source = file;
  } else {
    text = raw;
    source = '--data';
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${source} is not valid JSON: ${(error as Error).message}`);
  }
}

/**
 * A string flag value: `@file` reads a file, `@-` reads stdin, `@@text` is the literal `@text`.
 */
export async function readStringValue(raw: string, io: Pick<Io, 'readStdin'>): Promise<string> {
  if (raw.startsWith('@@')) return raw.slice(1);
  if (raw === '@-') return io.readStdin();
  if (raw.startsWith('@') && raw.length > 1) {
    const file = raw.slice(1);
    try {
      return await readFile(file, 'utf8');
    } catch (error) {
      throw new UsageError(`Cannot read ${file}: ${(error as Error).message}`);
    }
  }
  return raw;
}

/**
 * Builds the JSON body: --data first, then each body flag on top of it. Returns undefined when
 * the operation has no body and nothing was given.
 */
export async function buildBody(
  body: BodyDef | undefined,
  flags: Record<string, unknown>,
  data: unknown,
  io: Pick<Io, 'readStdin'>,
): Promise<unknown> {
  if (!body) {
    if (data !== undefined) throw new UsageError('This command takes no request body (--data).');
    return undefined;
  }
  const fieldFlags = body.fields.filter((field) => flags[field.flag] !== undefined);
  if (
    fieldFlags.length > 0 &&
    data !== undefined &&
    (typeof data !== 'object' || data === null || Array.isArray(data))
  ) {
    throw new UsageError('--data must be a JSON object when you also pass body flags.');
  }
  let result: unknown = data;
  if (fieldFlags.length > 0) {
    const merged: Record<string, unknown> = { ...((data as Record<string, unknown>) ?? {}) };
    for (const field of fieldFlags) {
      let value = flags[field.flag];
      if (field.type === 'string' && typeof value === 'string')
        value = await readStringValue(value, io);
      merged[field.name] = value;
    }
    result = merged;
  }

  if (result === undefined) {
    if (!body.required && body.requiredFields.length === 0) return undefined;
    result = {};
  }
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    const missing = body.requiredFields.filter((name) => !(name in (result as object)));
    if (missing.length > 0) {
      const names = missing.map((name) => {
        const field = body.fields.find((entry) => entry.name === name);
        return field ? `--${field.flag}` : `"${name}" (in --data)`;
      });
      throw new UsageError(
        `Missing required ${names.length === 1 ? 'field' : 'fields'}: ${names.join(', ')}.`,
      );
    }
  }
  return result;
}
