/**
 * What a refused shell command tells the agent, and what it leaves for counting (Security's E2
 * and E4): one sentence per reason with how to go on, a database write named as one, the reason
 * carried on the refusal record, and nothing new refused while the switch is off.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { checkShellProtectedWrites } from '../../../shared/policy/shell-protected-writes.js';
import { answerFrom } from '../guard-protocol.js';
import type { ShellChecker } from '../guard-host.js';
import {
  checkShellCall,
  refusalDetail,
  refusalWords,
  SHELL_DATABASE_WRITE_REASON,
} from '../refusal-words.js';
import type { ShellGuardRoots } from '../shell-check.js';
import { launchShell, launchShellRoots } from '../shell-guard-launch.js';
import { createShellPathGuardHook } from '../shell-path-guard.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-refusal-words-')));
const work = path.join(root, 'work');
const data = path.join(root, 'data');
mkdirSync(work, { recursive: true });
mkdirSync(data, { recursive: true });
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome: data,
  home: path.join(root, 'home'),
  accounts: [],
  env: {},
  agentHomes: () => [],
  shell: 'zsh',
};

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the switch', () => {
  it('refuses nothing new while it is off', () => {
    expect(refusalDetail('read f <<< x; echo y > $f', roots, 'none')).toEqual({ write: 'none' });
  });

  it.each([
    ['read f <<< x; echo y > $f', 'set-at-run-time'],
    ['echo y > "$(echo a)"', 'substitution'],
    ['echo y > $NOPE/a', 'unknown-name'],
  ])('with it on, %s is unclear: %s', (command, why) => {
    expect(refusalDetail(command, { ...roots, unclearRefuses: true }, 'none')).toEqual({
      write: 'unclear',
      why,
    });
  });
});

describe('each runtime turns the rule on', () => {
  it('Claude Code: the whole protected list, the rule, and the shell it runs', () => {
    const launched = launchShellRoots({ cwd: work, accountRoot: root, env: { SHELL: '/bin/zsh' } });
    expect(launched).toMatchObject({ protectedWrites: true, unclearRefuses: true, shell: 'zsh' });
  });

  it.each([
    [{ SHELL: '/bin/zsh' }, 'zsh'],
    [{ SHELL: '/bin/bash' }, 'bash'],
    [{ SHELL: '/bin/bash', CLAUDE_CODE_SHELL: '/bin/zsh' }, 'zsh'],
    [{ SHELL: '/usr/bin/fish' }, 'unknown'],
    [{}, 'unknown'],
  ])('reads Claude Code’s shell from %j as %s', (env, shell) => {
    expect(launchShell(env)).toBe(shell);
  });

  it.each([
    ['opencode', 'unknown'],
    ['doe', 'sh'],
  ] as const)('%s: the rule, and its shell as %s', async (runtime, shell) => {
    let seen: ShellGuardRoots | undefined;
    await checkShellProtectedWrites({
      command: 'ls',
      roots: {
        cwd: work,
        data,
        home: roots.home,
        accounts: [],
        agentFolders: [work],
        agentHomes: [],
      },
      full: true,
      raisesCard: true,
      runtime,
      check: async (_command, where) => {
        seen = where;
        return { outcome: 'checked', write: 'none', reaches: false };
      },
    });
    expect(seen).toMatchObject({ protectedWrites: true, unclearRefuses: true, shell });
  });
});

describe('what the agent is told', () => {
  it.each([
    ['unknown-name', 'a variable the command doesn’t set'],
    ['set-at-run-time', 'set while the command runs'],
    ['unmodelled-form', 'built in a way DorkOS doesn’t read'],
    ['substitution', 'Run that command first'],
    ['unclear-folder', 'from the root'],
  ] as const)('an unclear write for %s says how to go on', (why, words) => {
    const said = refusalWords({ write: 'unclear', why })!;
    expect(said).toContain(words);
    expect(said).toMatch(/write the path|from the root/i);
  });

  it.each([
    ["env -S 'rm x'", 'env -S'],
    ['env -iC /made-up rm x', 'env -C'],
    ['env -Z rm x', 'env option'],
  ] as const)('for %s, names the part it couldn’t read: %s', async (command, part) => {
    const answer = await checkShellCall(command, { ...roots, unclearRefuses: true }, false);
    // As it comes back from the guard's own process.
    const read = answerFrom({ type: 'answer', id: 1, answer }, 1);
    expect(read).toMatchObject({ write: 'unclear', part });
    expect(refusalWords(read!)).toContain(part === 'env option' ? 'options given to env' : part);
  });

  it('names a write to the database, on the runtimes with the protected list on', async () => {
    const command = `sqlite3 ${data}/dork.db "delete from sessions"`;
    const listed = await checkShellCall(command, { ...roots, protectedWrites: true }, false);
    expect(listed).toMatchObject({ write: 'writes', about: 'database' });
    expect(refusalWords(listed)).toBe(SHELL_DATABASE_WRITE_REASON);
  });

  it('tells OpenCode and Doe the same words for an unclear write', async () => {
    const check: ShellChecker = async () => ({
      outcome: 'checked',
      write: 'unclear',
      why: 'substitution',
      reaches: false,
    });
    const verdict = await checkShellProtectedWrites({
      command: 'x',
      roots: {
        cwd: work,
        data,
        home: roots.home,
        accounts: [],
        agentFolders: [work],
        agentHomes: [],
      },
      full: true,
      raisesCard: true,
      runtime: 'doe',
      check,
    });
    expect(verdict).toEqual({
      allowed: false,
      reason: refusalWords({ write: 'unclear', why: 'substitution' }),
    });
  });
});

describe('what is left for counting', () => {
  it('carries the reason on Claude Code’s refusal record', async () => {
    const recordRefusal = vi.fn();
    const hook = createShellPathGuardHook({ permissionMode: 'bypassPermissions' } as never, {
      check: async () => ({
        outcome: 'checked',
        write: 'unclear',
        why: 'unclear-folder',
        reaches: false,
      }),
      roots: () => roots,
      recordRefusal,
      log: { info: () => {}, warn: () => {} },
    });
    await hook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'x' },
        tool_use_id: 'toolu_why',
        cwd: work,
      } as unknown as HookInput,
      undefined,
      { signal: new AbortController().signal }
    );
    expect(recordRefusal).toHaveBeenCalledWith(
      expect.objectContaining({ verdict: 'unclear', why: 'unclear-folder' })
    );
  });

  it('takes only a known reason from the guard’s process', () => {
    const answer = (why: unknown) =>
      answerFrom({ type: 'answer', id: 1, answer: { write: 'unclear', reaches: false, why } }, 1);
    expect(answer('substitution')).toEqual({
      write: 'unclear',
      reaches: false,
      why: 'substitution',
    });
    expect(answer('a path from a command')).toEqual({ write: 'unclear', reaches: false });
  });
});
