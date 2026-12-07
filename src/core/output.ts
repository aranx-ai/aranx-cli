import { DEFAULT_CURSOR_PAGINATION, type Pagination } from '../types.ts';
import type { Context, Output } from './context.ts';
import { nextCursorOf, nextPageOf } from './http.ts';

type Style = (text: string) => string;

export interface Colors {
  bold: Style;
  dim: Style;
  red: Style;
  yellow: Style;
  green: Style;
  cyan: Style;
}

const plain: Style = (text) => text;
const ansi =
  (open: number, close: number): Style =>
  (text) =>
    `\u001b[${open}m${text}\u001b[${close}m`;

export function colors(enabled: boolean): Colors {
  if (!enabled)
    return { bold: plain, dim: plain, red: plain, yellow: plain, green: plain, cyan: plain };
  return {
    bold: ansi(1, 22),
    dim: ansi(2, 22),
    red: ansi(31, 39),
    yellow: ansi(33, 39),
    green: ansi(32, 39),
    cyan: ansi(36, 39),
  };
}

/** Color is on for a terminal unless NO_COLOR is set (any value), TERM=dumb, or --no-color. */
export function colorEnabled(
  out: Output,
  env: Record<string, string | undefined>,
  noColorFlag: boolean,
): boolean {
  if (noColorFlag) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.TERM === 'dumb') return false;
  if (env.FORCE_COLOR && env.FORCE_COLOR !== '0') return true;
  return out.isTTY;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI escapes
const ANSI = /\u001b\[[0-9;]*m/g;
const visibleLength = (text: string) => text.replace(ANSI, '').length;

export function printJson(out: Output, value: unknown): void {
  out.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function printNdjson(out: Output, value: unknown): void {
  out.write(`${JSON.stringify(value)}\n`);
}

function isScalar(value: unknown): value is string | number | boolean | null {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 3))}...` : flat;
}

function cell(value: unknown, max: number): string {
  if (value === null || value === undefined) return '-';
  if (isScalar(value)) return oneLine(String(value), max);
  if (Array.isArray(value)) {
    return value.every(isScalar) ? oneLine(value.join(', '), max) : `[${value.length}]`;
  }
  return oneLine(JSON.stringify(value), max);
}

const PRIORITY = [
  'id',
  'name',
  'title',
  'keyword',
  'slug',
  'status',
  'url',
  'scheduledDate',
  'publishedAt',
  'updatedAt',
  'createdAt',
];

/** Picks up to `max` columns, scalar fields first by PRIORITY, then in first-seen order. */
export function pickColumns(rows: readonly Record<string, unknown>[], max = 7): string[] {
  const seen: string[] = [];
  for (const row of rows.slice(0, 25)) {
    for (const [key, value] of Object.entries(row)) {
      if (
        !seen.includes(key) &&
        (isScalar(value) || (Array.isArray(value) && value.every(isScalar)))
      ) {
        seen.push(key);
      }
    }
  }
  const ordered = [
    ...PRIORITY.filter((key) => seen.includes(key)),
    ...seen.filter((key) => !PRIORITY.includes(key)),
  ];
  return ordered.slice(0, max);
}

/** `scheduledDate` -> "SCHEDULED DATE", `created_at` -> "CREATED AT". */
export function columnHeader(column: string): string {
  return column
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\s]+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * The width a table may use: the terminal width, or undefined when stdout is not a terminal
 * or reports no width. An undefined width means no column is cut.
 */
export function tableWidth(out: Output): number | undefined {
  return out.isTTY && out.columns && out.columns > 0 ? out.columns : undefined;
}

/** Longest cell text when the table has a width to fit. */
const MAX_CELL = 60;

export function renderTable(
  rows: readonly Record<string, unknown>[],
  c: Colors,
  width?: number,
  columns = pickColumns(rows),
): string {
  if (rows.length === 0) return `${c.dim('No results.')}\n`;
  if (columns.length === 0) return rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  const gap = 2;
  const maxCell = width === undefined ? Number.POSITIVE_INFINITY : MAX_CELL;
  const headers = columns.map(columnHeader);
  const natural = columns.map((column, i) =>
    Math.max(headers[i]!.length, ...rows.map((row) => cell(row[column], maxCell).length)),
  );
  // Shrink the widest columns until the table fits.
  const widths = [...natural];
  const total = () => widths.reduce((sum, w) => sum + w, 0) + gap * (widths.length - 1);
  while (width !== undefined && total() > width) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest]! <= 8) break;
    widths[widest]!--;
  }
  const pad = (text: string, w: number) => text + ' '.repeat(Math.max(0, w - visibleLength(text)));
  const lines = [
    headers
      .map((header, i) => c.bold(pad(oneLine(header, widths[i]!), widths[i]!)))
      .join('  ')
      .trimEnd(),
    ...rows.map((row) =>
      columns
        .map((column, i) => pad(cell(row[column], widths[i]!), widths[i]!))
        .join('  ')
        .trimEnd(),
    ),
  ];
  return `${lines.join('\n')}\n`;
}

/** Key/value view of one object. Nested objects show one level deep. */
export function renderKeyValue(
  value: Record<string, unknown>,
  c: Colors,
  extra: Array<[string, string]> = [],
): string {
  const rows: Array<[string, string]> = [];
  const add = (key: string, item: unknown) => {
    if (item === undefined) return;
    if (typeof item === 'string' && (item.length > 160 || item.includes('\n'))) {
      rows.push([key, `${oneLine(item, 80)} ${c.dim(`(${item.length} chars)`)}`]);
    } else {
      rows.push([key, cell(item, 160)]);
    }
  };
  for (const [key, item] of Object.entries(value)) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const entries = Object.entries(item as Record<string, unknown>);
      if (entries.length === 0) add(key, '{}');
      for (const [sub, subItem] of entries) add(`${key}.${sub}`, subItem);
    } else {
      add(key, item);
    }
  }
  rows.push(...extra);
  if (rows.length === 0) return `${c.dim('(empty)')}\n`;
  const keyWidth = Math.min(32, Math.max(...rows.map(([key]) => key.length)));
  return `${rows.map(([key, text]) => `${c.bold(key.padEnd(keyWidth))}  ${text}`).join('\n')}\n`;
}

/** A list response: `{ data: [...] }`, or an object with exactly one array of objects. */
export function listOf(
  value: unknown,
): { key: string; rows: Record<string, unknown>[] } | undefined {
  if (Array.isArray(value)) {
    return value.every((row) => row && typeof row === 'object')
      ? { key: '', rows: value }
      : undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.data))
    return { key: 'data', rows: record.data as Record<string, unknown>[] };
  const arrays = Object.entries(record).filter(
    ([, item]) =>
      Array.isArray(item) &&
      item.length > 0 &&
      item.every((row) => row && typeof row === 'object' && !Array.isArray(row)),
  );
  if (arrays.length === 1)
    return { key: arrays[0]![0], rows: arrays[0]![1] as Record<string, unknown>[] };
  return undefined;
}

export interface PrintOptions {
  etag?: string | null;
  /** How the answer pages. Default: the `{ data, nextCursor, hasMore }` envelope. */
  pagination?: Pagination;
  /** The flag that picks a page. Default: the cursor or page parameter name. */
  pageFlag?: string;
}

/** Prints an API answer: JSON when ctx.json, else a table or a key/value view. */
export function printResult(ctx: Context, value: unknown, options: PrintOptions = {}): void {
  const out = ctx.io.stdout;
  if (ctx.json) {
    printJson(out, value);
    return;
  }
  const c = colors(ctx.color);
  const width = tableWidth(out);
  if (typeof value === 'string') {
    out.write(value.endsWith('\n') ? value : `${value}\n`);
    return;
  }
  const list = listOf(value);
  if (list) {
    out.write(renderTable(list.rows, c, width));
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      const pagination = options.pagination ?? DEFAULT_CURSOR_PAGINATION;
      const hidden = new Set([list.key, 'data']);
      if (pagination.style === 'cursor') {
        hidden.add(pagination.nextCursorField);
        if (pagination.hasMoreField) hidden.add(pagination.hasMoreField);
      }
      const rest = Object.fromEntries(Object.entries(record).filter(([key]) => !hidden.has(key)));
      if (Object.keys(rest).length > 0) out.write(`\n${renderKeyValue(rest, c)}`);
      const next =
        pagination.style === 'cursor'
          ? nextCursorOf(record, pagination)
          : nextPageOf(record, pagination);
      if (next !== undefined) {
        const flag =
          options.pageFlag ??
          (pagination.style === 'cursor' ? pagination.cursorParam : pagination.pageParam);
        ctx.io.stderr.write(c.dim(`\nMore results. Add --all, or --${flag} ${next}\n`));
      }
    }
    return;
  }
  if (value && typeof value === 'object') {
    const extra: Array<[string, string]> = [];
    const record = value as Record<string, unknown>;
    if (options.etag && record.etag === undefined) extra.push(['ETag', options.etag]);
    out.write(renderKeyValue(record, c, extra));
    return;
  }
  out.write(`${String(value)}\n`);
}
