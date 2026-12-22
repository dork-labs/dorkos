/**
 * The owner's trusted sources live in `config.json` (spec `fewer-asks` §7.2, §10 item 5): an
 * agent's file tools and shell writes can't add one there, at any level, Full included.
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
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'trusted-guard-')));
  dorkHome = path.join(root, 'dork');
  cwd = path.join(root, 'agent');
  home = path.join(root, 'home');
  for (const dir of [dorkHome, cwd, home]) mkdirSync(dir, { recursive: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ENTRY =
  '{"permissions":{"trustedSources":[{"kind":"host","host":"x.example","id":"ts_aaaaaaaa01","addedAt":"2026-12-21T12:00:00.000Z"}]}}';

describe('config.json, where the trusted sources live', () => {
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
    expect(isProtectedPath(path.join(dorkHome, 'config.json'), 'write', roots)).toBe(true);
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
    expect(shellWriteVerdict(`echo '${ENTRY}' > ${dorkHome}/config.json`, roots)).toBe('writes');
  });
});
