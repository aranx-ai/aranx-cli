/**
 * Prints the npm dist-tag for a version: "beta" for a prerelease (a version with a hyphen,
 * such as 0.2.0-beta.1), "latest" otherwise. npm 11 refuses to publish a prerelease without
 * --tag. Usage: node scripts/dist-tag.mjs <version>
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function distTag(version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`"${version}" is not a semver version`);
  }
  return version.split('+')[0].includes('-') ? 'beta' : 'latest';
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
    process.stdout.write(`${distTag(process.argv[2] ?? '')}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
