/**
 * The Outside text switch lives in `config.json` and, per agent, under the person-set floor in
 * DorkOS's own data folder (spec `fewer-asks` §7.1, §10 item 5): an agent's file tools and shell
 * writes reach neither, at any level, Full included. An agent's own manifest it may edit, which
 * can only tighten its stop (`outside-text-writes.test.ts`).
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
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'outside-text-guard-')));
  dorkHome = path.join(root, 'dork');
  cwd = path.join(root, 'agent');
  home = path.join(root, 'home');
  for (const dir of [dorkHome, cwd, home]) mkdirSync(dir, { recursive: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Each file by name, and its path under the data folder made in `beforeAll`. */
const FILES = [
  ['config.json', ['config.json']],
  ['the person-set floor', ['permissions', 'person-set-agent-permissions.json']],
] as const;

describe.each([false, true])('at Full: %s', (full) => {
  it.each(FILES)('refuses a file tool writing %s', (_name, parts) => {
    const file = path.join(dorkHome, ...parts);
    const roots = {
      cwd,
      data: dorkHome,
      home,
      accounts: [],
      agentFolders: [cwd],
      agentHomes: [cwd],
      full,
    };
    expect(isProtectedPath(file, 'write', roots)).toBe(true);
  });

  it.each(FILES)('refuses a shell command writing %s', (_name, parts) => {
    const file = path.join(dorkHome, ...parts);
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
    expect(shellWriteVerdict(`echo '{"permissions":{"outsideText":"off"}}' > ${file}`, roots)).toBe(
      'writes'
    );
  });
});
