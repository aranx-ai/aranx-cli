/** JSON reference helpers for OpenAPI 3.1 documents (local refs only). */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unescapePointer(token: string): string {
  return decodeURIComponent(token).replace(/~1/g, '/').replace(/~0/g, '~');
}

/** Returns the target of a local `#/...` reference. Throws on a missing or external target. */
export function resolvePointer(doc: unknown, ref: string): unknown {
  if (!ref.startsWith('#')) {
    throw new Error(`Only local $ref values are supported, got ${ref}`);
  }
  const tokens = ref.slice(1).split('/').filter(Boolean).map(unescapePointer);
  let node: unknown = doc;
  for (const token of tokens) {
    if (Array.isArray(node)) {
      node = node[Number(token)];
    } else if (isObject(node)) {
      node = node[token];
    } else {
      node = undefined;
    }
    if (node === undefined) throw new Error(`Unresolved $ref ${ref}`);
  }
  return node;
}

/**
 * Follows `$ref` chains on one node. Sibling keys next to `$ref` (allowed in 3.1) win over the
 * target's keys.
 */
export function deref<T = unknown>(doc: unknown, node: unknown, depth = 0): T {
  if (depth > 32) throw new Error('A $ref chain is longer than 32 links');
  if (isObject(node) && typeof node.$ref === 'string') {
    const { $ref, ...siblings } = node;
    const target = deref(doc, resolvePointer(doc, $ref), depth + 1);
    if (Object.keys(siblings).length === 0) return target as T;
    return { ...(isObject(target) ? target : {}), ...siblings } as T;
  }
  return node as T;
}

/**
 * Returns a deep copy of `node` with every `$ref` inlined. A reference that points back into
 * its own chain stays as `{ $ref }`, so recursive schemas terminate.
 */
export function inlineRefs(doc: unknown, node: unknown, stack: string[] = []): unknown {
  if (Array.isArray(node)) return node.map((item) => inlineRefs(doc, item, stack));
  if (!isObject(node)) return node;
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    if (stack.includes(ref)) return { $ref: ref };
    const { $ref: _ignored, ...siblings } = node;
    const target = inlineRefs(doc, resolvePointer(doc, ref), [...stack, ref]);
    const rest = inlineRefs(doc, siblings, stack) as JsonObject;
    if (Object.keys(rest).length === 0) return target;
    return { ...(isObject(target) ? target : {}), ...rest };
  }
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = inlineRefs(doc, value, stack) as Json;
  }
  return out;
}

/** Collects every `$ref` string under `node`. */
export function collectRefs(node: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, into);
  } else if (isObject(node)) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') into.add(value);
      else collectRefs(value, into);
    }
  }
  return into;
}
