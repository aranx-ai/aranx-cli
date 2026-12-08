import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs script without types
import { compareVersions, distTag, movesLatest } from '../scripts/dist-tag.mjs';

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

  it('orders versions by semver precedence', () => {
    expect(compareVersions('0.1.0-beta.10', '0.1.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.1.0-beta.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0-beta', '0.1.0-beta.1')).toBeLessThan(0);
    expect(compareVersions('0.1.0-alpha.1', '0.1.0-beta.1')).toBeLessThan(0);
    expect(compareVersions('0.1.0-beta.1', '0.1.0-beta.1+build')).toBe(0);
    expect(compareVersions('0.2.0-beta.1', '0.1.9')).toBeGreaterThan(0);
  });

  it('moves latest to a newer prerelease only while latest is a prerelease', () => {
    expect(movesLatest('0.1.0-beta.3', '0.1.0-beta.2')).toBe(true);
    expect(movesLatest('0.1.0-beta.3', '')).toBe(true);
    expect(movesLatest('0.1.0-beta.1', '0.1.0-beta.2')).toBe(false);
    expect(movesLatest('0.2.0-beta.1', '0.1.0')).toBe(false);
    expect(movesLatest('0.2.0', '0.1.0-beta.2')).toBe(false);
  });

  it('answers --moves-latest with the exit code', () => {
    const run = (...args: string[]) => {
      try {
        execFileSync('node', [script, '--moves-latest', ...args], { stdio: 'ignore' });
        return 0;
      } catch (error) {
        return (error as { status: number }).status;
      }
    };
    expect(run('0.1.0-beta.3', '0.1.0-beta.2')).toBe(0);
    expect(run('0.2.0-beta.1', '0.1.0')).toBe(1);
    expect(run('v1')).toBe(2);
  });

  it('passes the tag to npm publish in the release workflow', () => {
    expect(workflow).toContain('node scripts/dist-tag.mjs');
    expect(workflow).toMatch(/npm publish .* --tag "\$DIST_TAG"/);
    expect(workflow).toContain('environment: npm');
    expect(workflow).toContain('id-token: write');
    expect(workflow).toContain('node scripts/dist-tag.mjs --moves-latest');
    expect(workflow).toContain('npm dist-tag add "$name@$version" latest');
  });
});
