/** Shapes shared by the generator and the runtime. The generator writes CommandDef[]. */

export type Access = 'read' | 'write' | 'danger';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** Cursor pages: send `cursorParam`, read `nextCursorField` until it is null. */
export interface CursorPagination {
  style: 'cursor';
  cursorParam: string;
  limitParam?: string;
  nextCursorField: string;
  /** When set, a page with this field false is the last one. */
  hasMoreField?: string;
  itemsField: string;
}

/** Numbered pages: step `pageParam` until the items read reach `totalField`. */
export interface PagePagination {
  style: 'page';
  pageParam: string;
  pageField?: string;
  pageSizeField?: string;
  totalField: string;
  itemsField: string;
}

export type Pagination = CursorPagination | PagePagination;

/** The page envelope of the resource API: `{ data, nextCursor, hasMore }`. */
export const DEFAULT_CURSOR_PAGINATION: CursorPagination = {
  style: 'cursor',
  cursorParam: 'cursor',
  limitParam: 'limit',
  nextCursorField: 'nextCursor',
  hasMoreField: 'hasMore',
  itemsField: 'data',
};

export type ScalarType = 'string' | 'integer' | 'number' | 'boolean';

/** A flag value type. Arrays accept repeated flags or comma-separated values. */
export interface FlagType {
  type: ScalarType | 'array';
  items?: ScalarType;
  enum?: readonly (string | number | boolean)[];
  nullable?: boolean;
  format?: string;
}

export interface ParamDef extends FlagType {
  /** Name in the API (path, query, or header). */
  name: string;
  in: 'path' | 'query' | 'header';
  /** CLI flag name, kebab-case, without dashes. */
  flag: string;
  required: boolean;
  description?: string;
  default?: unknown;
}

export interface BodyFieldDef extends FlagType {
  /** Top-level property name in the JSON body. */
  name: string;
  flag: string;
  required: boolean;
  description?: string;
}

export interface BodyDef {
  required: boolean;
  contentType: string;
  /** JSON schema with every $ref resolved (cycles stay as $ref). */
  schema: unknown;
  /** Required top-level fields, including ones that only --data can set. */
  requiredFields: readonly string[];
  fields: readonly BodyFieldDef[];
}

export interface CommandDef {
  operationId: string;
  group: string;
  action: string;
  method: HttpMethod;
  path: string;
  summary: string;
  description: string;
  access: Access;
  /** The server's internal operation name (`x-operation`). Errors may name it. */
  operation?: string;
  mcpTool?: string;
  /** The path has {websiteId}; --website fills it. */
  websiteScoped: boolean;
  /** How --all follows pages. Absent when the operation has no pages. */
  pagination?: Pagination;
  /** Path parameters other than websiteId, in path order. They are also positional arguments. */
  positionals: readonly string[];
  params: readonly ParamDef[];
  body?: BodyDef;
  /** The operation takes an If-Match header. */
  ifMatch: boolean;
  /** The operation takes an Idempotency-Key header. */
  idempotencyKey: boolean;
  /** A 2xx response carries an ETag header. */
  etag: boolean;
  /** With this query parameter set to one of these values, print this response field raw. */
  raw?: { param: string; values: readonly string[]; field: string };
  hidden?: boolean;
}

export interface GroupDef {
  name: string;
  tag: string;
  description?: string;
}
