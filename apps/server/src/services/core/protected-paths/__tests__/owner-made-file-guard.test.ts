/**
 * A person's marks on which agents they made live in the owner-made record,
 * under DorkOS's `permissions/` folder (spec `fewer-asks` §7.3, §10 item 5): an
 * agent's file tools and shell writes can't mark itself there, at any level,
 * Full included.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isProtectedPath } from '../protected-path-check.js';
import { shellWriteVerdict } from '../../../runtimes/claude-code/shell-guard/shell-check.js';

let root: string;
let dorkHome: string;
let cwd: string;
let home: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'owner-made-guard-')));
  dorkHome = path.join(root, 'dork');
  cwd = path.join(root, 'agent');
  home = path.join(root, 'home');
  for (const dir of [dorkHome, cwd, home]) mkdirSync(dir, { recursive: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MARK =
  '{"version":1,"agents":{},"marks":{"agent-a":{"state":"marked","folder":"/x","at":"2026-12-22T00:00:00.000Z"}}}';

describe('the owner-made record, where marks live', () => {
  const record = () => path.join(dorkHome, 'permissions', 'owner-made-agents.json');

  it.each([false, true])('refuses a file tool writing it (Full: %s)', (full) => {
    const roots = {
      cwd,
      data: dorkHome,
      home,
      accounts: [],
      agentFolders: [cwd],
      agentHomes: [cwd],
      full,
    };
    expect(isProtectedPath(record(), 'write', roots)).toBe(true);
  });

  it.each([false, true])('refuses a shell command writing it (Full: %s)', (full) => {
    const roots = {
      cwd,
      dorkHome,
      home,
      accounts: [],
      env: { HOME: home, DORK_HOME: dorkHome },
      agentHomes: () => [cwd],
      protectedWrites: true,
      full,
    };
    expect(shellWriteVerdict(`echo '${MARK}' > ${record()}`, roots)).toBe('writes');
  });
});
