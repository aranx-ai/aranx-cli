import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type FlagSpec, parseFlags, positionalIndexes } from '../src/core/args.ts';
import { buildBody, readDataArg } from '../src/core/body.ts';
import { UsageError } from '../src/core/errors.ts';
import type { BodyDef } from '../src/types.ts';
import { tempDir } from './helpers.ts';

const specs: FlagSpec[] = [
  { name: 'limit', type: 'integer' },
  { name: 'status', type: 'array', items: 'string', enum: ['planned', 'generated'] },
  { name: 'ids', type: 'array', items: 'string' },
  { name: 'dry-run', type: 'boolean' },
  { name: 'format', type: 'string', enum: ['markdown', 'html', 'json'] },
  { name: 'scheduled-date', type: 'string', nullable: true },
  { name: 'yes', short: 'y', type: 'boolean' },
];

describe('parseFlags', () => {
  it('parses typed values in both spellings', () => {
    const { flags, positionals } = parseFlags(
      ['abc', '--limit', '10', '--format=html', '--dry-run', '-y'],
      specs,
    );
    expect(flags).toEqual({ limit: 10, format: 'html', 'dry-run': true, yes: true });
    expect(positionals).toEqual(['abc']);
  });

  it('accepts repeated and comma-separated array values', () => {
    const { flags } = parseFlags(
      ['--status', 'planned,generated', '--ids', 'a', '--ids=b,c'],
      specs,
    );
    expect(flags.status).toEqual(['planned', 'generated']);
    expect(flags.ids).toEqual(['a', 'b', 'c']);
  });

  it('handles --no-<flag>, explicit booleans, and null for nullable fields', () => {
    expect(parseFlags(['--no-dry-run'], specs).flags['dry-run']).toBe(false);
    expect(parseFlags(['--dry-run=false'], specs).flags['dry-run']).toBe(false);
    expect(parseFlags(['--scheduled-date', 'null'], specs).flags['scheduled-date']).toBeNull();
  });

  it('rejects bad values with usage errors', () => {
    expect(() => parseFlags(['--limit', 'ten'], specs)).toThrow(/needs an integer/);
    expect(() => parseFlags(['--format', 'pdf'], specs)).toThrow(
      /must be one of: markdown, html, json/,
    );
    expect(() => parseFlags(['--status', 'planned,nope'], specs)).toThrow(UsageError);
    expect(() => parseFlags(['--limit'], specs)).toThrow(/needs a value/);
  });

  it('suggests the closest flag for a typo', () => {
    try {
      parseFlags(['--limt', '5'], specs);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(UsageError);
      expect((error as UsageError).hint).toBe('Did you mean --limit?');
    }
  });

  it('stops parsing flags after --', () => {
    expect(parseFlags(['--', '--limit'], specs).positionals).toEqual(['--limit']);
  });

  it('finds command words around global value flags', () => {
    const argv = ['--profile', 'dev', 'keywords', '--website', 'Shop', 'list', '--json'];
    expect(positionalIndexes(argv, new Set(['profile', 'website'])).map((i) => argv[i])).toEqual([
      'keywords',
      'list',
    ]);
  });
});

const body: BodyDef = {
  required: true,
  contentType: 'application/json',
  schema: {},
  requiredFields: ['keyword'],
  fields: [
    { name: 'keyword', flag: 'keyword', type: 'string', required: true },
    { name: 'dryRun', flag: 'dry-run', type: 'boolean', required: false },
    { name: 'content', flag: 'content', type: 'string', required: false },
  ],
};
const io = { readStdin: async () => '{"keyword":"from stdin"}' };

describe('body building', () => {
  it('reads --data inline, from a file, and from stdin', async () => {
    const dir = await tempDir();
    const file = join(dir, 'body.json');
    await writeFile(file, '{"keyword":"from file"}');
    expect(await readDataArg('{"keyword":"inline"}', io)).toEqual({ keyword: 'inline' });
    expect(await readDataArg(`@${file}`, io)).toEqual({ keyword: 'from file' });
    expect(await readDataArg('-', io)).toEqual({ keyword: 'from stdin' });
    await expect(readDataArg('{bad', io)).rejects.toThrow(/not valid JSON/);
  });

  it('lets flags override --data fields', async () => {
    const result = await buildBody(
      body,
      { keyword: 'flag', 'dry-run': true },
      { keyword: 'data', steering: { instructions: 'x' } },
      io,
    );
    expect(result).toEqual({ keyword: 'flag', dryRun: true, steering: { instructions: 'x' } });
  });

  it('reads a string field from @file', async () => {
    const dir = await tempDir();
    const file = join(dir, 'post.md');
    await writeFile(file, '# Title\n');
    const result = await buildBody(body, { keyword: 'k', content: `@${file}` }, undefined, io);
    expect(result).toEqual({ keyword: 'k', content: '# Title\n' });
    expect(await buildBody(body, { keyword: '@@handle' }, undefined, io)).toEqual({
      keyword: '@handle',
    });
  });

  it('names the missing required fields', async () => {
    await expect(buildBody(body, { 'dry-run': true }, undefined, io)).rejects.toThrow(
      'Missing required field: --keyword.',
    );
  });

  it('refuses --data for an operation without a body', async () => {
    await expect(buildBody(undefined, {}, { a: 1 }, io)).rejects.toThrow(/takes no request body/);
  });
});
