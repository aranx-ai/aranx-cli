import { describe, expect, it } from 'vitest';
import { helpWidth, wrap } from '../src/commands/help.ts';
import { colors, columnHeader, renderTable, tableWidth } from '../src/core/output.ts';
import { fakeFetch, json, makeIo, runCli, WEBSITE_A } from './helpers.ts';

const plain = colors(false);
const long = 'a long title that is much wider than eight characters';

describe('table headers', () => {
  it('splits camelCase and snake_case words', () => {
    expect(columnHeader('scheduledDate')).toBe('SCHEDULED DATE');
    expect(columnHeader('publishedAt')).toBe('PUBLISHED AT');
    expect(columnHeader('created_at')).toBe('CREATED AT');
    expect(columnHeader('id')).toBe('ID');
    expect(columnHeader('seoURLScore')).toBe('SEO URL SCORE');
  });

  it('prints split headers in a table', () => {
    const table = renderTable([{ id: 'k1', scheduledDate: '2027-01-15' }], plain, 120);
    expect(table.split('\n')[0]).toBe('ID  SCHEDULED DATE');
  });
});

describe('table width', () => {
  it('is unknown when stdout is not a terminal or reports no width', () => {
    expect(tableWidth({ write: () => {}, isTTY: false, columns: 80 })).toBeUndefined();
    expect(tableWidth({ write: () => {}, isTTY: true, columns: 0 })).toBeUndefined();
    expect(tableWidth({ write: () => {}, isTTY: true })).toBeUndefined();
    expect(tableWidth({ write: () => {}, isTTY: true, columns: 80 })).toBe(80);
  });

  it('cuts no column when the width is unknown', () => {
    const rows = [{ id: 'k1', title: long, keyword: long, status: 'planned' }];
    const table = renderTable(rows, plain, undefined);
    expect(table).toContain(long);
    expect(table).not.toContain('...');
  });

  it('shrinks columns to fit a known width', () => {
    const rows = [{ id: 'k1', title: long, keyword: long }];
    const table = renderTable(rows, plain, 40);
    for (const line of table.trimEnd().split('\n')) expect(line.length).toBeLessThanOrEqual(40);
    expect(table).toContain('...');
  });

  it('prints whole cells in a terminal that reports width 0', async () => {
    const io = makeIo({ tty: true });
    io.stdout.columns = 0;
    const fetch = fakeFetch(() =>
      json({ data: [{ id: 'k1', keyword: long }], nextCursor: null, hasMore: false }),
    );
    const result = await runCli(['keywords', 'list', '--website', WEBSITE_A], {
      fetch,
      io,
      env: { ARANX_API_KEY: `aranx_user_${'test'}key000000`, NO_COLOR: '1' },
    });
    expect(result.code, result.err).toBe(0);
    expect(result.out).toContain(long);
  });

  it('wraps help at 100 columns when the width is unknown', () => {
    expect(helpWidth({ columns: 0 })).toBe(100);
    expect(helpWidth({})).toBe(100);
    expect(helpWidth({ columns: 60 })).toBe(60);
  });
});

describe('help wrapping', () => {
  it('keeps a code span on one line', () => {
    const text = 'Undo: `aranx articles unpublish` or `aranx articles delete`.';
    for (const line of wrap(text, 20).split('\n')) {
      expect((line.match(/`/g) ?? []).length % 2).toBe(0);
    }
  });
});
