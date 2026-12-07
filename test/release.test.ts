import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs script without types
import { distTag } from '../scripts/dist-tag.mjs';

const script = fileURLToPath(new URL('../scripts/dist-tag.mjs', import.meta.url));
const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

describe('release dist-tag', () => {
  it('publishes a version with a hyphen as beta and others as latest', () => {
    expect(distTag('0.2.0-beta.1')).toBe('beta');
    expect(distTag('1.0.0-rc.2')).toBe('beta');
    expect(distTag('0.2.0')).toBe('latest');
    expect(distTag('0.2.0+build.5')).toBe('latest');
    expect(() => distTag('v0.2.0')).toThrow('not a semver version');
  });

  it('prints the tag from the command line', () => {
    expect(execFileSync('node', [script, '0.2.0-beta.1'], { encoding: 'utf8' })).toBe('beta\n');
    expect(execFileSync('node', [script, '0.2.0'], { encoding: 'utf8' })).toBe('latest\n');
  });

  it('passes the tag to npm publish in the release workflow', () => {
    expect(workflow).toContain('node scripts/dist-tag.mjs');
    expect(workflow).toMatch(/npm publish .* --tag "\$DIST_TAG"/);
    expect(workflow).toContain('environment: npm');
    expect(workflow).toContain('id-token: write');
  });
});
