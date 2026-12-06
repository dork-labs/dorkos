import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { shellWriteVerdict } from '../../../claude-code/shell-guard/shell-check.js';
import { protectedFileVerdict } from '../../../opencode/messaging/protected-files.js';

it.each([false, true])('refuses changes to project runtime configuration at Full=%s', (full) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'runtime-config-policy-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const data = path.join(root, 'data');
  const home = path.join(root, 'home');
  const roots = { cwd: root, data, home, accounts: [], agentFolders: [root], agentHomes: [], full };
  const shellRoots = {
    cwd: root,
    dorkHome: data,
    home,
    accounts: [],
    env: {},
    agentHomes: () => [],
    full,
    protectedWrites: true,
  };
  const edit = (file: string) =>
    protectedFileVerdict({ toolName: 'edit', input: JSON.stringify({ path: file }) }, roots);
  const write = (file: string) => shellWriteVerdict('touch ' + file, shellRoots);

  for (const file of [
    'sample/.opencode/example.txt',
    'sample/opencode.json',
    'sample/opencode.jsonc',
    'sample/.codex/config.toml',
  ]) {
    expect(edit(file), file).toBe('deny');
    expect(write(file), file).toBe('writes');
  }

  for (const file of [
    'sample/notes.txt',
    'sample/opencode.json.example',
    'sample/.codex/notes.md',
  ]) {
    expect(edit(file), file).toBeUndefined();
    expect(write(file), file).toBe('none');
  }
});
