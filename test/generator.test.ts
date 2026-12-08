import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildCommands,
  checkCollisions,
  flagTypeOf,
  GenerateError,
} from '../scripts/generator/commands.ts';
import { filterSpec } from '../scripts/generator/filter.ts';
import { deriveAction, groupFromTag, kebab } from '../scripts/generator/naming.ts';
import { inlineRefs, type JsonObject } from '../scripts/generator/refs.ts';
import type { CommandDef } from '../src/types.ts';

const upcoming = JSON.parse(
  readFileSync(new URL('./fixtures/upcoming.json', import.meta.url), 'utf8'),
) as JsonObject;
const current = JSON.parse(
  readFileSync(new URL('../spec/openapi.json', import.meta.url), 'utf8'),
) as JsonObject;

function find(commands: CommandDef[], operationId: string): CommandDef {
  const command = commands.find((entry) => entry.operationId === operationId);
  if (!command) throw new Error(`no command for ${operationId}`);
  return command;
}

describe('naming', () => {
  it('kebab-cases names', () => {
    expect(kebab('maxDifficulty')).toBe('max-difficulty');
    expect(kebab('created_after')).toBe('created-after');
    expect(kebab('If-Match')).toBe('if-match');
    expect(kebab('websiteId')).toBe('website-id');
  });

  it('derives the group from the tag', () => {
    expect(groupFromTag('Website keywords')).toBe('keywords');
    expect(groupFromTag('Website business memory')).toBe('business-memory');
    expect(groupFromTag('Website seo')).toBe('seo');
    expect(groupFromTag('Websites')).toBe('websites');
    expect(groupFromTag('Organization')).toBe('organization');
  });

  const action = (
    method: string,
    path: string,
    group: string,
    listLike = false,
    siblingMethods: string[] = [],
  ) => deriveAction({ method, path, group, listLike, siblingMethods });

  it('derives CRUD actions', () => {
    expect(action('GET', '/v1/websites/{websiteId}/keywords', 'keywords', true)).toBe('list');
    expect(action('POST', '/v1/websites/{websiteId}/keywords', 'keywords')).toBe('create');
    expect(action('GET', '/v1/websites/{websiteId}/keywords/{keywordId}', 'keywords')).toBe('get');
    expect(action('PATCH', '/v1/websites/{websiteId}/keywords/{keywordId}', 'keywords')).toBe(
      'update',
    );
    expect(action('DELETE', '/v1/websites/{websiteId}/keywords/{keywordId}', 'keywords')).toBe(
      'delete',
    );
    expect(action('GET', '/v1/websites', 'websites', true)).toBe('list');
    expect(action('GET', '/v1/websites/{websiteId}', 'websites')).toBe('get');
    expect(action('GET', '/v1/websites/{websiteId}/dashboard', 'dashboard')).toBe('get');
  });

  it('derives subresource actions', () => {
    expect(action('POST', '/v1/websites/{websiteId}/keywords/{keywordId}/rename', 'keywords')).toBe(
      'rename',
    );
    expect(
      action('GET', '/v1/websites/{websiteId}/articles/{articleId}/publish-status', 'articles'),
    ).toBe('publish-status');
    expect(action('GET', '/v1/websites/{websiteId}/seo/ai-visibility', 'seo')).toBe(
      'ai-visibility',
    );
    expect(
      action('GET', '/v1/websites/{websiteId}/publishing/webhook/deliveries', 'publishing'),
    ).toBe('webhook-deliveries');
    expect(
      action(
        'GET',
        '/v1/websites/{websiteId}/articles/{articleId}/sync-history/{snapshotId}',
        'articles',
      ),
    ).toBe('get-sync-history');
    expect(
      action('PATCH', '/v1/websites/{websiteId}/content-settings/images', 'content-settings'),
    ).toBe('update-images');
    expect(
      action('POST', '/v1/websites/{websiteId}/articles/{articleId}/images', 'articles', false, [
        'GET',
        'POST',
      ]),
    ).toBe('create-images');
    expect(action('GET', '/v1/me', 'account')).toBe('me');
  });
});

describe('filterSpec', () => {
  it('keeps only x-access operations and the components they reach', () => {
    const filtered = filterSpec(upcoming);
    const paths = filtered.paths as JsonObject;
    expect(paths['/v1/articles']).toBeUndefined();
    expect(Object.keys(paths)).toContain('/v1/websites/{websiteId}/keywords');
    const schemas = (filtered.components as JsonObject).schemas as JsonObject;
    expect(schemas.Unused).toBeUndefined();
    expect(schemas.Node).toBeDefined();
    expect(schemas.PageMeta).toBeDefined();
    expect(((filtered.components as JsonObject).securitySchemes as JsonObject).oauth).toBeDefined();
    expect((filtered.tags as JsonObject[]).map((tag) => tag.name)).not.toContain('Articles');
  });

  it('is stable when run on its own output', () => {
    const once = filterSpec(upcoming);
    expect(filterSpec(once)).toEqual(once);
    expect(filterSpec(current)).toEqual(current);
  });
});

describe('$ref resolution', () => {
  it('inlines refs and keeps recursive refs as $ref', () => {
    const node = inlineRefs(upcoming, { $ref: '#/components/schemas/MemoryPatch' }) as JsonObject;
    const tree = (node.properties as JsonObject).tree as JsonObject;
    expect(tree.type).toBe('object');
    const children = (tree.properties as JsonObject).children as JsonObject;
    expect(children.items).toEqual({ $ref: '#/components/schemas/Node' });
  });

  it('classifies flag types through refs, anyOf null, and arrays', () => {
    expect(flagTypeOf(upcoming, { $ref: '#/components/schemas/KeywordStatus' })).toEqual({
      type: 'string',
      enum: ['planned', 'generating', 'generated', 'failed'],
    });
    expect(flagTypeOf(upcoming, { anyOf: [{ type: 'integer' }, { type: 'null' }] })).toEqual({
      type: 'integer',
      nullable: true,
    });
    expect(flagTypeOf(upcoming, { type: ['string', 'null'] })).toEqual({
      type: 'string',
      nullable: true,
    });
    expect(flagTypeOf(upcoming, { type: 'array', items: { type: 'integer' } })).toEqual({
      type: 'array',
      items: 'integer',
    });
    expect(flagTypeOf(upcoming, { type: 'object' })).toBeNull();
  });

  it('builds commands from the upcoming shape with no code change', () => {
    const { commands, groups } = buildCommands(filterSpec(upcoming));
    const list = find(commands, 'keywordsList');
    expect(list).toMatchObject({
      group: 'keywords',
      action: 'list',
      pagination: { style: 'cursor', itemsField: 'data' },
      websiteScoped: true,
    });
    expect(list.params.map((param) => param.flag)).toEqual(['limit', 'cursor', 'status']);
    expect(list.params.find((param) => param.flag === 'status')).toMatchObject({
      type: 'array',
      items: 'string',
      enum: ['planned', 'generating', 'generated', 'failed'],
    });
    expect(list.params.find((param) => param.flag === 'limit')).toMatchObject({
      type: 'integer',
      default: 25,
    });

    const create = find(commands, 'keywordsCreate');
    expect(create.action).toBe('create');
    expect(create.idempotencyKey).toBe(true);
    expect(create.etag).toBe(true);
    expect(create.body?.required).toBe(true);
    expect(create.body?.requiredFields).toEqual(['keyword']);
    const flags = create.body!.fields.map((field) => field.flag);
    expect(flags).toEqual(['dry-run', 'keyword', 'scheduled-date', 'status', 'tags']);
    expect(create.body!.fields.find((field) => field.flag === 'scheduled-date')?.nullable).toBe(
      true,
    );
    expect(JSON.stringify(create.body!.schema)).not.toContain('$ref');

    expect(find(commands, 'articlesList').pagination?.style).toBe('cursor');
    expect(find(commands, 'articleImagesList').action).toBe('images');
    expect(find(commands, 'articleImagesCreate').action).toBe('create-images');
    expect(find(commands, 'articleImagesCreate').positionals).toEqual(['articleId']);
    const memory = find(commands, 'businessMemoryUpdate');
    expect(memory).toMatchObject({ group: 'business-memory', action: 'update', ifMatch: true });
    expect(memory.body!.fields.map((field) => field.flag)).toEqual(['core-positioning']);
    expect(find(commands, 'organizationGet')).toMatchObject({
      group: 'organization',
      action: 'get',
      websiteScoped: false,
    });
    expect(find(commands, 'organizationMembersList').action).toBe('members');
    expect(groups.map((group) => group.name)).toEqual([
      'articles',
      'business-memory',
      'keywords',
      'organization',
      'publishing',
    ]);
  });

  it('renames a body flag that collides with a parameter flag', () => {
    const spec = structuredClone(upcoming);
    const post = ((spec.paths as JsonObject)['/v1/websites/{websiteId}/keywords'] as JsonObject)
      .post as JsonObject;
    post.parameters = [{ name: 'status', in: 'query', schema: { type: 'string' } }];
    const { commands } = buildCommands(filterSpec(spec));
    const flags = find(commands, 'keywordsCreate').body!.fields.map((field) => field.flag);
    expect(flags).toContain('body-status');
  });
});

describe('pagination detection', () => {
  const CURSOR = {
    style: 'cursor',
    cursorParam: 'cursor',
    limitParam: 'limit',
    nextCursorField: 'nextCursor',
    hasMoreField: 'hasMore',
    itemsField: 'data',
  };

  it('reads the object form of x-pagination', () => {
    const { commands } = buildCommands(filterSpec(upcoming));
    expect(find(commands, 'keywordsList').pagination).toEqual(CURSOR);
  });

  it('reads a cursor object without hasMoreField and with another items field', () => {
    const { commands } = buildCommands(filterSpec(upcoming));
    const history = find(commands, 'articleSyncHistoryList');
    expect(history.pagination).toEqual({
      style: 'cursor',
      cursorParam: 'cursor',
      limitParam: 'limit',
      nextCursorField: 'nextCursor',
      itemsField: 'entries',
    });
    expect(history.action).toBe('sync-history');
  });

  it('reads the page style', () => {
    const { commands } = buildCommands(filterSpec(upcoming));
    expect(find(commands, 'webhookDeliveriesList').pagination).toEqual({
      style: 'page',
      pageParam: 'page',
      pageField: 'page',
      pageSizeField: 'pageSize',
      totalField: 'total',
      itemsField: 'logs',
    });
  });

  it('falls back to the string form and to the page envelope', () => {
    const spec = structuredClone(upcoming);
    const get = ((spec.paths as JsonObject)['/v1/websites/{websiteId}/keywords'] as JsonObject)
      .get as JsonObject;
    get['x-pagination'] = 'cursor';
    const { commands } = buildCommands(filterSpec(spec));
    expect(find(commands, 'keywordsList').pagination).toEqual(CURSOR);
    expect(find(commands, 'articlesList').pagination).toEqual(CURSOR);
    expect(find(commands, 'articleImagesList').pagination).toBeUndefined();
  });

  it('refuses an x-pagination object the CLI cannot follow', () => {
    const withPagination = (value: JsonObject) => {
      const spec = structuredClone(upcoming);
      const get = ((spec.paths as JsonObject)['/v1/websites/{websiteId}/keywords'] as JsonObject)
        .get as JsonObject;
      get['x-pagination'] = value;
      return () => buildCommands(filterSpec(spec));
    };
    expect(withPagination({ style: 'offset' })).toThrow(/"offset" is not "cursor" or "page"/);
    expect(withPagination({ style: 'cursor', itemsField: 'data' })).toThrow(
      /keywordsList: x-pagination.nextCursorField is missing/,
    );
    expect(
      withPagination({ style: 'page', pageParam: 'p', totalField: 'total', itemsField: 'x' }),
    ).toThrow(/query parameter "p"/);
  });

  it('finds every paged list in the current spec', () => {
    const { commands } = buildCommands(current);
    const paged = commands.filter((command) => command.pagination);
    expect(paged).toHaveLength(10);
    expect(find(commands, 'keywordsList').pagination).toEqual(CURSOR);
    expect(find(commands, 'visibilityKeywordsList').pagination).toEqual(CURSOR);
    expect(find(commands, 'websitesList').pagination).toEqual(CURSOR);
    expect(find(commands, 'publishingWebhookDeliveriesList').pagination).toMatchObject({
      style: 'page',
      itemsField: 'logs',
      totalField: 'total',
    });
  });
});

describe('collisions', () => {
  it('fails with a clear error when two operations get the same name', () => {
    const spec = structuredClone(upcoming);
    const paths = spec.paths as JsonObject;
    paths['/v1/websites/{websiteId}/keywords/list'] = {
      get: {
        operationId: 'keywordsListAgain',
        tags: ['Website keywords'],
        'x-access': 'read',
        responses: {},
      },
    };
    expect(() => buildCommands(filterSpec(spec))).toThrow(GenerateError);
    expect(() => buildCommands(filterSpec(spec))).toThrow(
      /"aranx keywords list" names two operations: keywordsList.*keywordsListAgain/s,
    );
  });

  it('accepts an override that resolves the collision', () => {
    const spec = structuredClone(upcoming);
    (spec.paths as JsonObject)['/v1/websites/{websiteId}/keywords/list'] = {
      get: {
        operationId: 'keywordsListAgain',
        tags: ['Website keywords'],
        'x-access': 'read',
        responses: {},
      },
    };
    const { commands } = buildCommands(filterSpec(spec), {
      keywordsListAgain: { action: 'list-again' },
    });
    expect(find(commands, 'keywordsListAgain').action).toBe('list-again');
  });

  it('refuses generated names that shadow built-in commands', () => {
    const base = find(buildCommands(filterSpec(upcoming)).commands, 'organizationGet');
    expect(() => checkCollisions([{ ...base, group: 'login' }])).toThrow(/built-in/);
    expect(() => checkCollisions([{ ...base, group: 'websites', action: 'use' }])).toThrow(
      /built-in/,
    );
  });

  it('generates the current spec without collisions', () => {
    expect(() => buildCommands(current)).not.toThrow();
  });
});

describe('help text for the CLI', () => {
  const { commands: built } = buildCommands(current);
  const tools = built.map((command) => command.mcpTool).filter(Boolean) as string[];
  const texts = built.flatMap((command) => [
    command.summary,
    command.description,
    ...command.params.map((param) => param.description ?? ''),
    ...(command.body?.fields ?? []).map((field) => field.description ?? ''),
  ]);

  it('names CLI commands instead of MCP tools', () => {
    for (const tool of tools) {
      const pattern = new RegExp(`(?<![\\w.])${tool}(?!\\w)`);
      expect(
        texts.filter((text) => pattern.test(text)),
        tool,
      ).toEqual([]);
    }
    expect(find(built, 'keywordsCreate').description).toContain(
      'use `aranx keywords update` instead',
    );
    expect(find(built, 'articlesUpdate').description).toContain('run `aranx articles push`');
  });

  it('turns "Pass <param>" into flags and positionals and drops websiteId', () => {
    expect(texts.filter((text) => /\b[Pp]ass websiteId\b/.test(text))).toEqual([]);
    expect(find(built, 'publishingArticlesPublish').description).toContain(
      'Pass <article-id> and --status.',
    );
    expect(find(built, 'keywordsCreate').description).toContain(
      'pass --keyword (the search phrase), optionally --scheduled-date',
    );
    expect(find(built, 'keywordsCreate').description).toContain('Run it with --dry-run first');
    expect(find(built, 'articlesGet').description).toContain('this etag as --if-match');
    expect(find(built, 'keywordsList').description).toContain(
      'use --all, or pass nextCursor as --cursor',
    );
    // A word after "the" is prose, not the flag.
    expect(find(built, 'knowledgeOverridesReset').description).toContain('Pass the field.');
  });

  it('drops MCP wording', () => {
    const me = find(built, 'meGet').description;
    expect(me).not.toMatch(/^Call this first/);
    expect(texts.filter((text) => /\btools?\b/.test(text))).toEqual([]);
  });
});
