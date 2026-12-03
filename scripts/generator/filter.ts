import { collectRefs, isObject, type Json, type JsonObject, resolvePointer } from './refs.ts';

export const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'] as const;

/** An operation is part of the resource API when it has `x-access`. */
export function isResourceOperation(operation: unknown): boolean {
  return isObject(operation) && typeof operation['x-access'] === 'string';
}

function sortKeys(value: Json): Json {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isObject(value)) return value;
  const out: JsonObject = {};
  for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key] as Json);
  return out;
}

/**
 * Keeps only operations with `x-access` and the components they reach. The result is stable:
 * filtering a filtered spec returns the same document.
 */
export function filterSpec(spec: JsonObject): JsonObject {
  const paths: JsonObject = {};
  const sourcePaths = isObject(spec.paths) ? spec.paths : {};
  for (const pathKey of Object.keys(sourcePaths).sort()) {
    const item = sourcePaths[pathKey];
    if (!isObject(item)) continue;
    const kept: JsonObject = {};
    for (const [key, value] of Object.entries(item)) {
      const isMethod = (HTTP_METHODS as readonly string[]).includes(key);
      if (isMethod) {
        if (isResourceOperation(value)) kept[key] = value as Json;
      } else {
        kept[key] = value as Json;
      }
    }
    if (HTTP_METHODS.some((method) => method in kept)) paths[pathKey] = kept;
  }

  // Components reachable from the kept paths, followed transitively.
  const reachable = new Set<string>();
  const queue = [...collectRefs(paths)];
  const security = spec.security;
  while (queue.length > 0) {
    const ref = queue.pop()!;
    if (reachable.has(ref)) continue;
    reachable.add(ref);
    for (const next of collectRefs(resolvePointer(spec, ref))) queue.push(next);
  }

  const components: JsonObject = {};
  const sourceComponents = isObject(spec.components) ? spec.components : {};
  for (const [section, entries] of Object.entries(sourceComponents)) {
    if (!isObject(entries)) continue;
    const keep: JsonObject = {};
    for (const [name, value] of Object.entries(entries)) {
      // Security schemes have no $ref to them; keep them all.
      if (section === 'securitySchemes' || reachable.has(`#/components/${section}/${name}`)) {
        keep[name] = value as Json;
      }
    }
    if (Object.keys(keep).length > 0) components[section] = keep;
  }

  const usedTags = new Set<string>();
  for (const item of Object.values(paths)) {
    if (!isObject(item)) continue;
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (isObject(operation) && Array.isArray(operation.tags)) {
        for (const tag of operation.tags) if (typeof tag === 'string') usedTags.add(tag);
      }
    }
  }

  const out: JsonObject = {};
  for (const [key, value] of Object.entries(spec)) {
    if (key === 'paths' || key === 'components' || key === 'tags') continue;
    out[key] = value as Json;
  }
  if (security !== undefined) out.security = security;
  if (Array.isArray(spec.tags)) {
    out.tags = spec.tags.filter(
      (tag) => isObject(tag) && typeof tag.name === 'string' && usedTags.has(tag.name),
    );
  }
  out.paths = paths;
  out.components = sortKeys(components);
  return out;
}
