import type { FlagType, ScalarType } from '../types.ts';
import { UsageError } from './errors.ts';

export interface FlagSpec extends FlagType {
  name: string;
  short?: string;
  description?: string;
  /** Shown in help as the value name, for example <id>. */
  valueName?: string;
  required?: boolean;
  hidden?: boolean;
}

export interface ParsedArgs {
  flags: Record<string, unknown>;
  positionals: string[];
}

/** Flags every command accepts. */
export const GLOBAL_FLAGS: FlagSpec[] = [
  { name: 'help', short: 'h', type: 'boolean', description: 'Show help' },
  {
    name: 'json',
    type: 'boolean',
    description: 'Print JSON (default when stdout is not a terminal)',
  },
  {
    name: 'profile',
    type: 'string',
    valueName: 'name',
    description: 'Profile to use (ARANX_PROFILE)',
  },
  {
    name: 'api-url',
    type: 'string',
    valueName: 'url',
    description: 'API base URL (ARANX_API_URL)',
  },
  {
    name: 'debug',
    type: 'boolean',
    description: 'Print requests and timings to stderr, tokens redacted',
  },
  { name: 'no-color', type: 'boolean', description: 'Disable color (NO_COLOR)', hidden: true },
  { name: 'version', short: 'v', type: 'boolean', description: 'Print the version', hidden: true },
];

export function globalValueFlags(extra: readonly FlagSpec[] = []): Set<string> {
  return new Set(
    [...GLOBAL_FLAGS, ...extra].filter((flag) => flag.type !== 'boolean').map((flag) => flag.name),
  );
}

/**
 * Indexes of the words that are not flags or flag values, using only the flags known before
 * the command is (global ones). The dispatcher reads the command name from the first ones.
 */
export function positionalIndexes(argv: readonly string[], valueFlags: Set<string>): number[] {
  const out: number[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      for (let j = i + 1; j < argv.length; j++) out.push(j);
      break;
    }
    if (arg.startsWith('--') && arg.length > 2) {
      if (!arg.includes('=') && valueFlags.has(arg.slice(2))) i++;
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1 && !/^-\d/.test(arg)) continue;
    out.push(i);
  }
  return out;
}

function distance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i]![j] = Math.min(
        rows[i - 1]![j]! + 1,
        rows[i]![j - 1]! + 1,
        rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return rows[a.length]![b.length]!;
}

/** The closest candidate within an edit distance of 2, for "did you mean" hints. */
export function closest(word: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = 3;
  for (const candidate of candidates) {
    const d = distance(word, candidate);
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best;
}

function convertScalar(flag: string, type: ScalarType, raw: string, spec: FlagType): unknown {
  if (spec.nullable && raw === 'null') return null;
  switch (type) {
    case 'integer': {
      if (!/^-?\d+$/.test(raw)) throw new UsageError(`--${flag} needs an integer, got "${raw}".`);
      return Number(raw);
    }
    case 'number': {
      const value = Number(raw);
      if (raw.trim() === '' || Number.isNaN(value)) {
        throw new UsageError(`--${flag} needs a number, got "${raw}".`);
      }
      return value;
    }
    case 'boolean': {
      if (/^(true|1|yes)$/i.test(raw)) return true;
      if (/^(false|0|no)$/i.test(raw)) return false;
      throw new UsageError(`--${flag} needs true or false, got "${raw}".`);
    }
    default:
      return raw;
  }
}

function checkEnum(flag: string, value: unknown, spec: FlagType): void {
  if (!spec.enum || value === null) return;
  if (!spec.enum.some((allowed) => String(allowed) === String(value))) {
    throw new UsageError(`--${flag} must be one of: ${spec.enum.join(', ')}. Got "${value}".`);
  }
}

/** Parses flags against their specs. Unknown flags are usage errors with a suggestion. */
export function parseFlags(argv: readonly string[], specs: readonly FlagSpec[]): ParsedArgs {
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const byShort = new Map(specs.filter((spec) => spec.short).map((spec) => [spec.short!, spec]));
  const flags: Record<string, unknown> = {};
  const positionals: string[] = [];

  const assign = (spec: FlagSpec, raw: string | undefined, negated: boolean) => {
    if (spec.type === 'boolean') {
      const value = negated
        ? false
        : raw === undefined
          ? true
          : convertScalar(spec.name, 'boolean', raw, spec);
      flags[spec.name] = value;
      return;
    }
    if (raw === undefined) throw new UsageError(`--${spec.name} needs a value.`);
    if (spec.type === 'array') {
      const items =
        spec.nullable && raw === 'null'
          ? null
          : raw
              .split(',')
              .map((part) => part.trim())
              .filter(Boolean);
      if (items === null) {
        flags[spec.name] = null;
        return;
      }
      const converted = items.map((item) => {
        const value = convertScalar(spec.name, spec.items ?? 'string', item, {
          ...spec,
          nullable: false,
        });
        checkEnum(spec.name, value, spec);
        return value;
      });
      const existing = Array.isArray(flags[spec.name]) ? (flags[spec.name] as unknown[]) : [];
      flags[spec.name] = [...existing, ...converted];
      return;
    }
    const value = convertScalar(spec.name, spec.type, raw, spec);
    checkEnum(spec.name, value, spec);
    flags[spec.name] = value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--') && arg.length > 2) {
      const eq = arg.indexOf('=');
      let name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      let negated = false;
      let spec = byName.get(name);
      if (!spec && name.startsWith('no-')) {
        const base = byName.get(name.slice(3));
        if (base?.type === 'boolean') {
          spec = base;
          negated = true;
          name = base.name;
        }
      }
      if (!spec) {
        const suggestion = closest(name, byName.keys());
        throw new UsageError(
          `Unknown flag --${name}.`,
          suggestion ? `Did you mean --${suggestion}?` : 'Run with --help to see the flags.',
        );
      }
      if (spec.type === 'boolean' || inline !== undefined) {
        assign(spec, inline, negated);
      } else {
        const next = argv[i + 1];
        if (next === undefined || (next.startsWith('--') && next.length > 2)) {
          throw new UsageError(`--${name} needs a value.`);
        }
        assign(spec, next, false);
        i++;
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length === 2 && arg !== '-') {
      const spec = byShort.get(arg.slice(1));
      if (!spec) throw new UsageError(`Unknown flag ${arg}.`, 'Run with --help to see the flags.');
      if (spec.type === 'boolean') assign(spec, undefined, false);
      else {
        const next = argv[++i];
        assign(spec, next, false);
      }
      continue;
    }
    positionals.push(arg);
  }
  return { flags, positionals };
}
