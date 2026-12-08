/**
 * Prints the npm dist-tag for a version: "beta" for a prerelease (a version with a hyphen,
 * such as 0.2.0-beta.1), "latest" otherwise. npm 11 refuses to publish a prerelease without
 * --tag. Usage: node scripts/dist-tag.mjs <version>
 *
 * With --moves-latest, exits 0 when a prerelease should also take "latest": while no
 * stable version exists ("latest" is empty or a prerelease) and the version is newer.
 * Usage: node scripts/dist-tag.mjs --moves-latest <version> [<current latest>]
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parse(version) {
  const match = SEMVER.exec(version);
  if (!match) throw new Error(`"${version}" is not a semver version`);
  return { core: match.slice(1, 4).map(Number), pre: match[4]?.split('.') ?? [] };
}

export function distTag(version) {
  return parse(version).pre.length > 0 ? 'beta' : 'latest';
}

/** Semver precedence: negative when a < b, 0 when equal, positive when a > b. */
export function compareVersions(a, b) {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export function movesLatest(version, currentLatest) {
  if (distTag(version) === 'latest') return false;
  if (!currentLatest) return true;
  return distTag(currentLatest) === 'beta' && compareVersions(version, currentLatest) > 0;
}

const isMain = () => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
};

if (isMain()) {
  try {
    if (process.argv[2] === '--moves-latest') {
      process.exit(movesLatest(process.argv[3] ?? '', process.argv[4] ?? '') ? 0 : 1);
    }
    process.stdout.write(`${distTag(process.argv[2] ?? '')}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
}
