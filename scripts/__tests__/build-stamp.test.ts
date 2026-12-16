/**
 * The official-release build stamp (ADR 261122-133041): what the release
 * workflows write is what the server reads, and nothing else writes one.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { buildStampJson, writeBuildStamp } from '../../packages/cli/scripts/build-stamp.ts';
import {
  currentBuildStamps,
  parseBuildStamp,
  readBuildStamps,
} from '../../apps/server/src/lib/distribution/build-stamp.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(path.join(repo, file), 'utf8');

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('build-stamp writer', () => {
  it('writes a stamp the server reads back', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'build-stamp-'));
    writeBuildStamp(dir, 'npm', '0.150.0');
    writeBuildStamp(dir, 'docker', '0.150.0');
    expect(readBuildStamps(dir)).toEqual([
      { channel: 'npm', version: '0.150.0' },
      { channel: 'docker', version: '0.150.0' },
    ]);
  });

  it('refuses an unknown channel or a version that is not a release', () => {
    expect(() => buildStampJson('homebrew', '0.150.0')).toThrow(/channel/);
    expect(() => buildStampJson('npm', 'v0.150.0')).toThrow(/version/);
    expect(() => buildStampJson('npm', '0.150.0; rm -rf /')).toThrow(/version/);
  });
});

describe('readBuildStamps', () => {
  it('is empty for a build with no stamps folder', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'build-stamp-'));
    expect(readBuildStamps(dir)).toEqual([]);
  });

  it('reads nothing for a server running from source, whatever is on disk', () => {
    expect(currentBuildStamps()).toEqual([]);
  });

  it('refuses a stamp whose channel is not its file name', () => {
    expect(parseBuildStamp(buildStampJson('npm', '0.150.0'), 'docker')).toBeNull();
  });

  it.each([
    '',
    'not json',
    '[]',
    '{"v":2,"channel":"npm","version":"0.150.0"}',
    '{"v":1,"channel":"npm"}',
  ])('refuses %j', (text) => {
    expect(parseBuildStamp(text, 'npm')).toBeNull();
  });
});

describe('who writes a stamp', () => {
  it('the Dockerfile writes the same bytes, only when asked, only on the runtime target', () => {
    const dockerfile = read('Dockerfile');
    const runtime = dockerfile.slice(dockerfile.indexOf('FROM served AS runtime'));
    expect(runtime).toContain('ARG DORKOS_BUILD_STAMP=\n');
    expect(runtime).toContain('if [ "$DORKOS_BUILD_STAMP" = "docker" ]');
    const format = /printf '(\{[^']+\})\\n' "\$DORKOS_VERSION"/.exec(runtime)?.[1];
    expect(format).toBeDefined();
    expect(format!.replace('%s', '0.150.0') + '\n').toBe(buildStampJson('docker', '0.150.0'));
    // Nowhere before the runtime stage: the hub and every test target carry none.
    expect(dockerfile.slice(0, dockerfile.indexOf('FROM served AS runtime'))).not.toContain(
      'DORKOS_BUILD_STAMP'
    );
  });

  it('publish-docker.yml asks for it on the runtime build only', () => {
    const workflow = read('.github/workflows/publish-docker.yml');
    expect(workflow.match(/DORKOS_BUILD_STAMP=docker/g)).toHaveLength(1);
    const runtimeJob = workflow.slice(
      workflow.indexOf('  build-and-push:'),
      workflow.indexOf('  build-and-push-hub:')
    );
    expect(runtimeJob).toContain('DORKOS_BUILD_STAMP=docker');
  });

  it('desktop-release.yml stamps only a tagged, signed, non-rehearsal build', () => {
    const workflow = read('.github/workflows/desktop-release.yml');
    const steps = workflow.split('- name: Stamp the official desktop build').slice(1);
    expect(steps).toHaveLength(2);
    for (const step of steps) {
      expect(step).toMatch(/^\s+if: inputs\.tag != '' && inputs\.sign && !inputs\.dry_run/);
      expect(step).toContain('apps/desktop/dist desktop "${RELEASE_TAG#v}"');
      // Re-releasing a tag cut before the writer existed skips, never fails.
      const guard = step.indexOf('if [ ! -f packages/cli/scripts/build-stamp.ts ]; then');
      expect(guard).toBeGreaterThan(-1);
      expect(step.indexOf('exit 0')).toBeGreaterThan(guard);
      expect(step.indexOf('exit 0')).toBeLessThan(step.indexOf('node --experimental-strip-types'));
    }
  });

  it('the npm stamp comes from the release-branch build, and the publish checks it is there', () => {
    expect(read('packages/cli/scripts/release-cli.ts')).toContain(
      "if (branch) writeBuildStamp(join(root, 'packages/cli/dist'), 'npm', pkg.version);"
    );
    expect(read('.github/workflows/release-publish.yml')).toContain(
      'package/dist/build-stamps/npm.json'
    );
  });

  it('no ordinary build or pack script writes one', () => {
    for (const file of [
      'packages/cli/scripts/build.ts',
      'apps/desktop/scripts/build-server.ts',
      'package.json',
      'packages/cli/package.json',
      'apps/desktop/package.json',
    ]) {
      expect(read(file), file).not.toMatch(/build-stamp/);
    }
  });
});
