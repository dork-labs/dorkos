/**
 * DOR-2393: the collector that reads what steers npm from a staged package.
 * A root entry whose name matches a steering file only ignoring case (npm on
 * a case-insensitive disk reads `Node_Modules` as `node_modules`) can never
 * be shown to be the same, on any file system.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packageContentHash } from '../content-hash.js';
import { NpmResolutionCollector, npmResolutionChanged } from '../npm-resolution.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Stage `files` and read them as an install or an update check does. */
async function collect(files: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), 'npm-resolution-'));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), text);
  }
  const collector = new NpmResolutionCollector();
  await packageContentHash(root, collector.onFile);
  return { collector, root };
}

const CLEAN = { status: 'clean' as const, customized: [] };

describe('NpmResolutionCollector (DOR-2393)', () => {
  it.each([
    ['a node_modules spelled in other case', { 'Node_Modules/zod/index.js': 'z' }],
    ['a lockfile spelled in other case', { 'Package-Lock.json': '{}' }],
    ['a shrinkwrap spelled in other case', { 'NPM-Shrinkwrap.json': '{}' }],
  ])('reads %s as shipped and unreadable, so it counts as changed', async (_what, files) => {
    const { collector, root } = await collect({ 'package.json': '{"name":"a"}', ...files });
    const next = await collector.finish(root);

    expect(next).toEqual({ ships: true, fingerprint: null });
    expect(npmResolutionChanged(next, 'sha256:' + '0'.repeat(64), CLEAN)).toBe(true);
  });

  it('gives the same answer when finished twice', async () => {
    const { collector, root } = await collect({ 'node_modules/zod/index.js': 'z' });
    const first = await collector.finish(root);

    expect(first.ships).toBe(true);
    expect(first.fingerprint).toMatch(/^sha256:/);
    expect(await collector.finish(root)).toEqual(first);
  });
});
