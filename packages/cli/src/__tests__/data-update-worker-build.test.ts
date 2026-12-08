/**
 * The data update's worker ships beside the server bundle under the name the
 * server looks for. Without it the update still runs, but on the main thread,
 * with no progress between steps; nothing else in CI would notice. A full build
 * is too slow here, so these are static checks on the build script.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../../../', import.meta.url);

/** Read a repo file. */
function read(relative: string): string {
  return readFileSync(new URL(relative, ROOT), 'utf8');
}

describe('data update worker build entry', () => {
  it('is bundled as ESM, with better-sqlite3 external, to the name the server resolves', () => {
    const script = read('packages/cli/scripts/build-server-children.ts');
    const at = script.indexOf('packages/db/src/data-update/worker.ts');
    expect(at).toBeGreaterThan(-1);
    const call = script.slice(script.lastIndexOf('await build(', at), script.indexOf('});', at));
    const name = read('packages/db/src/data-update/run.ts').match(
      /export const DATA_UPDATE_WORKER_FILE = '([^']+)'/
    )?.[1];

    expect(name).toBe('data-update-worker.mjs');
    expect(call).toContain(`'server/${name}'`);
    expect(call).toMatch(/format:\s*'esm'/);
    expect(call).toMatch(/bundle:\s*true/);
    expect(call).toMatch(/external:\s*\['better-sqlite3'\]/);
  });
});
