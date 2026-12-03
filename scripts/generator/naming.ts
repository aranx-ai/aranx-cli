/** Naming rules that turn OpenAPI tags, paths, and parameter names into CLI names. */

/** `maxDifficulty` -> `max-difficulty`, `created_after` -> `created-after`, `If-Match` -> `if-match`. */
export function kebab(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

/** "Website keywords" -> "keywords", "Website business memory" -> "business-memory". */
export function groupFromTag(tag: string): string {
  return kebab(tag.replace(/^Website\s+/i, ''));
}

function isParam(segment: string): boolean {
  return segment.startsWith('{') && segment.endsWith('}');
}

/** Path segments after the version and the website scope. */
export function scopedSegments(path: string): { segments: string[]; websiteScoped: boolean } {
  let segments = path.split('/').filter(Boolean);
  if (segments[0] && /^v\d+$/.test(segments[0])) segments = segments.slice(1);
  const websiteScoped = segments[0] === 'websites' && segments[1] === '{websiteId}';
  if (websiteScoped) segments = segments.slice(2);
  return { segments, websiteScoped };
}

export interface ActionInput {
  method: string;
  path: string;
  group: string;
  /** The GET response is a list (cursor pagination or a `data` array). */
  listLike: boolean;
  /** Methods defined on the same path, upper-case. */
  siblingMethods: readonly string[];
}

/**
 * Derives the action name:
 * - the group's own collection: list (GET of a list), get, create, update, delete
 * - one item of it (`/{id}`): get, update, delete
 * - a subresource: its static segments joined with "-" (`push`, `publish-status`,
 *   `webhook-deliveries`), with a verb prefix for writes on a resource that also has a GET
 *   (`update-images`, `delete-links`, `create-notes`), and `get-` for a GET of one item of it.
 */
export function deriveAction(input: ActionInput): string {
  const method = input.method.toUpperCase();
  let { segments } = scopedSegments(input.path);

  // Drop the leading segments that spell the group name.
  for (let take = segments.length; take > 0; take--) {
    const head = segments.slice(0, take);
    if (head.some(isParam)) continue;
    if (head.join('-') === input.group) {
      segments = segments.slice(take);
      break;
    }
  }

  const statics = segments.filter((segment) => !isParam(segment)).map(kebab);
  const endsWithParam = segments.length > 0 && isParam(segments[segments.length - 1]!);

  if (statics.length === 0) {
    const isItem = segments.length > 0;
    switch (method) {
      case 'GET':
        return !isItem && input.listLike ? 'list' : 'get';
      case 'POST':
        return 'create';
      case 'PUT':
      case 'PATCH':
        return 'update';
      case 'DELETE':
        return 'delete';
      default:
        return method.toLowerCase();
    }
  }

  const name = statics.join('-');
  switch (method) {
    case 'GET':
      return endsWithParam ? `get-${name}` : name;
    case 'POST':
      if (endsWithParam) return `create-${name}`;
      return input.siblingMethods.includes('GET') ? `create-${name}` : name;
    case 'PUT':
    case 'PATCH':
      return `update-${name}`;
    case 'DELETE':
      return `delete-${name}`;
    default:
      return `${method.toLowerCase()}-${name}`;
  }
}
