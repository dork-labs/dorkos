/**
 * The shell guard gives an opened home the same answer the file tools do, with the protected-files
 * list on as every launch has it (DOR-5746): the agent's own setup is its to write, its
 * `.dork/agent.json` is not, and nothing else on the list opens.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isProtectedPath } from '../../../../core/protected-paths/protected-path-check.js';
import { shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';

let root: string;
let agent: string;
let other: string;
let nested: string;
let roots: ShellGuardRoots;

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'open-home-writes-')));
  const dorkHome = path.join(root, 'dork');
  const home = path.join(root, 'home');
  agent = path.join(dorkHome, 'agents', 'warden');
  other = path.join(dorkHome, 'agents', 'ledger');
  // A project in the home that is itself a registered agent.
  nested = path.join(agent, 'projects', 'shop');
  for (const dir of [
    path.join(agent, '.claude', 'skills'),
    path.join(agent, '.dork'),
    path.join(agent, 'notes', '.dork'),
    path.join(agent, 'tools', '.claude-plugin'),
    path.join(agent, 'vendored', '.dork', 'plugins'),
    path.join(other, '.claude', 'skills'),
    path.join(nested, '.dork'),
    home,
  ])
    mkdirSync(dir, { recursive: true });
  for (const file of ['notes/todo.md', 'tools/old.md', 'vendored/x.md', '.dork/agent.json'])
    writeFileSync(path.join(agent, file), 'x');
  // An old copy of a marketplace package left in the home's scratch folder.
  const copy = path.join(agent, 'tmp', 'abp112', 'plugins', 'app-builder-pack');
  mkdirSync(path.join(copy, '.claude-plugin'), { recursive: true });
  mkdirSync(path.join(copy, '.dork'), { recursive: true });
  writeFileSync(path.join(copy, '.claude-plugin', 'plugin.json'), '{}');
  writeFileSync(path.join(copy, '.dork', 'manifest.json'), '{}');
  // A skill link whose target is gone.
  symlinkSync(
    path.join(agent, '.agents', 'skills', 'gone'),
    path.join(agent, '.claude', 'skills', 'review-window')
  );
  writeFileSync(path.join(nested, '.dork', 'agent.json'), '{}');
  roots = {
    cwd: agent,
    dorkHome,
    home,
    accounts: [path.join(root, 'account')],
    env: { HOME: home, DORK_HOME: dorkHome },
    agentHomes: () => [agent, other, nested],
    protectedWrites: true,
    full: true,
  };
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const open = () => ({ ...roots, openHome: agent });

describe('an opened home under the protected-files list', () => {
  it('lets the agent write and remove its own setup', () => {
    expect(shellWriteVerdict(`echo x > ${agent}/.claude/skills/a.md`, open())).toBe('none');
    expect(shellWriteVerdict(`rm -rf ${agent}/.claude/skills`, open())).toBe('none');
    expect(shellWriteVerdict(`echo {} > ${agent}/.mcp.json`, open())).toBe('none');
  });

  it('keeps its own setup refused while the home is closed', () => {
    expect(shellWriteVerdict(`echo x > ${agent}/.claude/skills/a.md`, roots)).toBe('writes');
  });

  it('keeps its agent file refused, by name and by removing the folder it sits in', () => {
    expect(shellWriteVerdict(`echo {} > ${agent}/.dork/agent.json`, open())).toBe('writes');
    expect(shellWriteVerdict(`rm -rf ${agent}/.dork`, open())).toBe('writes');
    expect(shellWriteVerdict(`rm -rf ${agent}`, open())).toBe('writes');
  });

  it("keeps another agent's setup refused, a registered home inside this one included", () => {
    expect(shellWriteVerdict(`echo x > ${other}/.claude/skills/a.md`, open())).toBe('writes');
    expect(shellWriteVerdict(`echo {} > ${nested}/.dork/agent.json`, open())).toBe('writes');
    expect(shellWriteVerdict(`echo x > ${nested}/.claude/skills/a.md`, open())).toBe('writes');
  });

  it('opens only the rules that guard the open home itself, in the shared check', () => {
    const listRoots = {
      cwd: agent,
      data: roots.dorkHome,
      home: roots.home,
      accounts: roots.accounts,
      agentFolders: [agent],
      agentHomes: [agent, other, nested],
      openHome: agent,
      full: true,
    };
    const writes = (file: string) => isProtectedPath(file, 'write', listRoots);
    expect(writes(path.join(agent, '.claude', 'skills', 'a.md'))).toBe(false);
    expect(writes(path.join(agent, '.dork', 'agent.json'))).toBe(true);
    expect(writes(path.join(nested, '.claude', 'skills', 'a.md'))).toBe(true);
    expect(writes(path.join(other, '.claude', 'skills', 'a.md'))).toBe(true);
    // A home under the data folder the registry hasn't noticed yet.
    expect(writes(path.join(roots.dorkHome, 'agents', 'newcomer', '.mcp.json'))).toBe(true);
  });

  it('removes a file beside a nested .dork/ or .claude-plugin/ folder', () => {
    expect(shellWriteVerdict(`rm ${agent}/notes/todo.md`, open())).toBe('none');
    expect(shellWriteVerdict(`rm ${agent}/tools/old.md`, open())).toBe('none');
    expect(shellWriteVerdict(`rm ${agent}/vendored/x.md`, open())).toBe('none');
  });

  it("removes an old package copy in the agent's own scratch folder", () => {
    expect(shellWriteVerdict(`rm -rf ${agent}/tmp/abp112`, open())).toBe('none');
    expect(shellWriteVerdict(`rm -rf ${agent}/tmp`, open())).toBe('none');
  });

  it('removes a broken link in its own skills', () => {
    expect(shellWriteVerdict(`rm ${agent}/.claude/skills/review-window`, open())).toBe('none');
    expect(shellWriteVerdict(`rm ${agent}/.claude/skills/review-window`, roots)).toBe('writes');
  });

  it('keeps installed packages refused at any depth', () => {
    expect(shellWriteVerdict(`rm -rf ${agent}/vendored`, open())).toBe('writes');
  });
});
