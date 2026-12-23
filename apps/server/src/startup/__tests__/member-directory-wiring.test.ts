/**
 * Who fills the member directory's slot (spec `member-checks` G4): startup, in
 * production, before the rooms are wired; the test helper
 * (`__tests__/wire-member-directory.ts`) only in tests, so no production module
 * may import it, and the production line must stay. Startup's wiring file is
 * exempt from the owner-checks ratchet by name, so it may read the owner only
 * through the directory's own two reads, handed over and called nowhere else.
 *
 * @module startup/__tests__/member-directory-wiring
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lexWithoutComments } from '../../../../../scripts/lib/code-only.mjs';

/** `apps/server/src`, resolved from this file rather than from the cwd. */
const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Every `.ts` file under `apps/server/src`, excluding tests and declaration files. */
async function productionSources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      files.push(...(await productionSources(full)));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

/** An import or re-export of the test helper, by any relative path. */
const HELPER_IMPORT =
  /from\s+['"][^'"]*wire-member-directory(?:\.js)?['"]|import\(\s*['"][^'"]*wire-member-directory/u;

describe('the member directory slot is filled by startup, not by the test helper', () => {
  it('no production module imports the test helper', async () => {
    // Purpose: fails if production code could lean on the test-only wiring.
    const sources = await productionSources(SERVER_SRC);
    expect(sources.length).toBeGreaterThan(100);
    const reaching: string[] = [];
    for (const file of sources) {
      if (HELPER_IMPORT.test(await readFile(file, 'utf-8'))) {
        reaching.push(path.relative(SERVER_SRC, file));
      }
    }
    expect(reaching).toEqual([]);
  });

  it('startup hands the directory exactly two owner reads and one login read, and reads the owner nowhere else', async () => {
    // Purpose: fails if the wiring file, exempt from the owner-checks ratchet by name, gained
    // any other auth import, called an owner read itself instead of handing it over, or
    // handed the directory a fourth read.
    const wiring = await readFile(path.join(SERVER_SRC, 'startup/member-directory.ts'), 'utf-8');
    // Comments blanked, strings kept: the import paths and the reads are what is checked.
    const { code, parseErrors } = lexWithoutComments(wiring, 'member-directory.ts');
    expect(parseErrors).toBe(0);
    const authImports = [
      ...code.matchAll(/import\s+\{([^}]*)\}\s+from\s+'[^']*core\/auth\/[^']*'/gu),
    ]
      .flatMap((m) => m[1]!.split(',').map((name) => name.trim()))
      .filter(Boolean)
      .sort();
    expect(authImports).toEqual(['ownerAccountExists', 'readOwnerAccount']);
    expect(code.match(/readOwnerAccount/gu)).toHaveLength(2);
    expect(code.match(/ownerAccountExists/gu)).toHaveLength(2);
    expect(code).toContain('ownerAccountId: () => readOwnerAccount()?.id ?? null,');
    expect(code).toContain('ownerExists: ownerAccountExists,');
    const reads = code.match(/createPrivateSpaceDirectory\(\{([^}]*)\}\)/u)?.[1] ?? '';
    const keys = [...reads.matchAll(/^\s*(\w+)\s*[:,]/gmu)].map((m) => m[1]).sort();
    expect(keys).toEqual(['loginOn', 'ownerAccountId', 'ownerExists']);
    expect(code.match(/configManager/gu)).toHaveLength(2);
    expect(code).toContain("return configManager.get('auth')?.enabled === true;");
    const sources = [...code.matchAll(/from\s+'([^']+)'/gu)].map((m) => m[1]).sort();
    expect(sources).toEqual([
      '../services/core/auth/gate-policy.js',
      '../services/core/auth/index.js',
      '../services/core/config-manager.js',
      '../services/core/member-checks/index.js',
      '../services/core/member-checks/member-directory.js',
    ]);
  });

  it('the server wires the directory before it wires the rooms', async () => {
    // Purpose: fails if the production line that fills the slot were removed or moved after
    // the rooms, which would only show at boot.
    const index = await readFile(path.join(SERVER_SRC, 'index.ts'), 'utf-8');
    const space = await readFile(path.join(SERVER_SRC, 'startup/compose/space.ts'), 'utf-8');
    expect(space).toContain('wireMemberDirectory();');
    const wired = index.indexOf('space.wireMembers();');
    const rooms = index.indexOf('await wireRooms(');
    expect(wired).toBeGreaterThan(-1);
    expect(rooms).toBeGreaterThan(wired);
  });
});
