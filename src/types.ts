/** Shapes shared by the generator and the runtime. The generator writes CommandDef[]. */

export type Access = 'read' | 'write' | 'danger';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Pagination = 'cursor' | 'none';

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
  mcpTool?: string;
  /** The path has {websiteId}; --website fills it. */
  websiteScoped: boolean;
  pagination: Pagination;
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
