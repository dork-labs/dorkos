/**
 * Who fills the agent-defaults reader slot (T17c, architect review of #5326):
 * `core/agent-defaults/agent-execution-defaults` holds the permission gate's
 * reader in a module slot whose default answers "no Files & commands stop". The
 * gate fills it when its module loads. So the gate's module must load before the
 * first session, task or room read, or an agent's own stop silently goes missing.
 *
 * ES modules evaluate every static import before the importing module's body. So
 * if a boot root reaches `permission-enforcement.ts` through static (non-type)
 * imports, the slot is filled before that root's body runs a single read. This
 * checks that for the server (`index.ts`, whose body calls `start()`) and the
 * eval harness (`harness-boot.ts`), and that the gate fills the slot at module
 * top level rather than inside a function someone has to call.
 *
 * @module startup/__tests__/agent-permissions-reader-wiring
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** `apps/server/src`, resolved from this file rather than from the cwd. */
const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const GATE = path.join(SERVER_SRC, 'services/core/capabilities/permission-enforcement.ts');

/** A static, value-carrying relative import or re-export (type-only ones load nothing). */
const STATIC_IMPORT =
  /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/gmu;

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** The `.ts` files one module statically imports, resolved as the build resolves `.js`. */
async function staticDeps(file: string): Promise<string[]> {
  const source = await readFile(file, 'utf-8');
  const out: string[] = [];
  for (const match of source.matchAll(STATIC_IMPORT)) {
    const base = path.normalize(path.join(path.dirname(file), match[1]!));
    const candidates = [
      base.endsWith('.js') ? `${base.slice(0, -3)}.ts` : base,
      `${base}.ts`,
      path.join(base, 'index.ts'),
    ];
    for (const candidate of candidates) {
      if (await isFile(candidate)) {
        out.push(candidate);
        break;
      }
    }
  }
  return out;
}

/** Whether `root` reaches `target` through static imports alone. */
async function reaches(root: string, target: string): Promise<boolean> {
  const seen = new Set<string>([root]);
  const queue = [root];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (file === target) return true;
    for (const dep of await staticDeps(file)) {
      if (!seen.has(dep)) {
        seen.add(dep);
        queue.push(dep);
      }
    }
  }
  return false;
}

describe('the permission gate fills the agent-defaults reader before any boot root reads', () => {
  it.each(['index.ts', 'harness-boot.ts'])(
    '%s statically imports the permission gate',
    async (root) => {
      // Purpose: fails if a boot root could run its first session, task or room read
      // before the gate's module has loaded and filled the reader slot.
      expect(await reaches(path.join(SERVER_SRC, root), GATE)).toBe(true);
    }
  );

  it('the gate fills the slot at module top level', async () => {
    // Purpose: fails if the call moved into a function, so loading the module would no
    // longer be enough to fill the slot.
    const gate = await readFile(GATE, 'utf-8');
    expect(gate).toMatch(/^setAgentPermissionsReader\(/mu);
  });
});
