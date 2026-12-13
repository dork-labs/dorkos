/**
 * Throwaway home, data and project folders for a Codex transport test, so its
 * turns never render the real home's protected files (the throwaway-home rule).
 *
 * @module services/runtimes/codex/__tests__/throwaway-folders
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';
import { codexProtectedConfig } from '../policy/protected-profile.js';
import { settleBackgroundScans } from '../policy/expand-deep-globs.js';
import type { makeAppServerHarness } from './app-server-harness.js';

type Harness = ReturnType<typeof makeAppServerHarness>;

/**
 * Make the folders, removed when the test finishes, and a request builder
 * whose turns use them.
 *
 * @param h - The harness whose requests to build on.
 * @param settled - Let the home's background scan land first (DOR-4358). On
 *   macOS a cold load names the home's secrets with `**` patterns until that
 *   scan lands, and the next load names them exactly: a different load, so its
 *   thread is forked. A test that resumes a stuck thread must not see that fork.
 */
export async function throwawayFolders(h: Harness, settled = true) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-transport-')));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const data = path.join(root, 'data');
  const cwd = path.join(root, 'project');
  for (const dir of [home, data, cwd]) fs.mkdirSync(dir);
  const filePolicy = {
    roots: { cwd, home, data, accounts: [], agentHomes: [], agentFolders: [cwd] },
    writable: [cwd],
  };
  if (settled) {
    await codexProtectedConfig(cwd, filePolicy, { permissionMode: 'default' });
    await settleBackgroundScans(home);
    await settleBackgroundScans(data);
  }
  const request = (overrides: Parameters<Harness['request']>[0]) => {
    const base = h.request(overrides);
    return { ...base, cwd, tools: { ...base.tools, filePolicy } };
  };
  return { home, data, request };
}
