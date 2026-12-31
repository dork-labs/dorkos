/**
 * The shell guard measures a relative path from the folder each call really starts in: Claude
 * Code's shell keeps a `cd` from one call to the next (`hookInput.cwd`), and OpenCode's `bash`
 * takes a `workdir`. A call whose folder isn't known has no folder to measure from: its relative
 * writes are refused, never measured from the turn's folder, and its reads and absolute writes go
 * on as normal. When no check runs, the shared OpenCode/Doe check lets a call go on below Full
 * only to a person's card.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { noteToolInput, type NativeToolInput } from '../../../opencode/events/permission-input.js';
import {
  toolPart,
  toolStateRunning,
  toolStatePending,
} from '../../../opencode/__tests__/opencode-sse-fixtures.js';
import { mapPermissionAsked } from '../../../opencode/events/session-event-mapper.js';
import { resolveApprovalDecision as openCodeDecision } from '../../../opencode/messaging/approvals.js';
import { resolveApprovalDecision } from '../../../shared/policy/approvals.js';
import { shellStartFolder } from '../../../opencode/messaging/ask-guards.js';
import { checkShellProtectedWrites } from '../../../shared/policy/shell-protected-writes.js';
import type { ShellChecker } from '../guard-host.js';
import { refusalDetail } from '../refusal-words.js';
import { checkShellCommand, shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';
import {
  createShellPathGuardHook,
  SHELL_READ_ASK_REASON,
  SHELL_UNREADABLE_DENY_REASON,
} from '../shell-path-guard.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-call-folder-')));
const home = path.join(root, 'home');
const data = path.join(root, 'data');
const agent = path.join(data, 'agents', 'scout');
const work = path.join(root, 'work');
for (const file of [path.join(agent, '.claude', 'x'), path.join(home, '.ssh', 'id_ed25519')]) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '');
}
mkdirSync(work);
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome: data,
  home,
  accounts: [],
  env: {},
  agentHomes: () => [agent],
};

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const inProcess: ShellChecker = async (command, where, reads) => ({
  outcome: 'checked',
  ...(await checkShellCommand(command, where, reads)),
});

/** Claude Code's hook, at one level, for a call started in `cwd`. */
async function hookAnswer(permissionMode: string, command: string, cwd?: string) {
  const recordRefusal = vi.fn();
  const hook = createShellPathGuardHook({ permissionMode } as never, {
    check: inProcess,
    roots: () => roots,
    recordRefusal,
    log: { info: () => {}, warn: () => {} },
  });
  const input = {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command },
    tool_use_id: 'toolu_folder',
    ...(cwd === undefined ? {} : { cwd }),
  } as unknown as HookInput;
  const result = (await hook(input, undefined, { signal: new AbortController().signal })) as {
    hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
  };
  return { out: result.hookSpecificOutput, recordRefusal };
}

const SETUP_WRITE = 'echo x > .claude/settings.json';

describe('the reader measures from the folder a call starts in', () => {
  it('reads a relative setup write from the start, not the turn’s folder', () => {
    expect(shellWriteVerdict(SETUP_WRITE, roots)).toBe('none');
    expect(shellWriteVerdict(SETUP_WRITE, { ...roots, start: agent })).toBe('writes');
  });
});

describe('Claude Code’s hook', () => {
  it.each(['default', 'bypassPermissions'])(
    'refuses a relative setup write from a call that kept a `cd` into a home, at %s',
    async (permissionMode) => {
      expect((await hookAnswer(permissionMode, SETUP_WRITE, work)).out).toBeUndefined();
      const { out } = await hookAnswer(permissionMode, SETUP_WRITE, agent);
      expect(out?.permissionDecision).toBe('deny');
    }
  );

  it('asks about a relative protected read from the folder the call is in', async () => {
    const { out } = await hookAnswer('default', 'cat .ssh/id_ed25519', home);
    expect(out?.permissionDecision).toBe('ask');
    expect(out?.permissionDecisionReason).toBe(SHELL_READ_ASK_REASON);
  });

  it.each(['default', 'bypassPermissions'])(
    'refuses a relative write from a call that doesn’t say its folder, at %s',
    async (permissionMode) => {
      const { out, recordRefusal } = await hookAnswer(permissionMode, 'echo x > out.txt');
      expect(out?.permissionDecision).toBe('deny');
      expect(out?.permissionDecisionReason).toBe(SHELL_UNREADABLE_DENY_REASON);
      expect(recordRefusal).toHaveBeenCalledWith(
        expect.objectContaining({ verdict: 'unreadable' })
      );
    }
  );

  it('lets reads and absolute writes from such a call go on as normal', async () => {
    expect((await hookAnswer('default', `echo x > ${work}/out.txt`)).out).toBeUndefined();
    expect((await hookAnswer('default', 'ls -la')).out).toBeUndefined();
    const read = await hookAnswer('default', `cat ${home}/.ssh/id_ed25519`);
    expect(read.out?.permissionDecision).toBe('ask');
  });
});

describe('OpenCode’s and Doe’s shell check', () => {
  const listCheck = (start: string | null | undefined, full: boolean, command = SETUP_WRITE) =>
    checkShellProtectedWrites({
      command,
      ...(start === undefined ? {} : { start }),
      raisesCard: true,
      roots: { cwd: work, data, home, accounts: [], agentFolders: [work], agentHomes: [agent] },
      full,
      runtime: 'opencode',
      check: inProcess,
    });

  it('measures from the folder the call names', async () => {
    expect((await listCheck(undefined, true)).allowed).toBe(true);
    expect((await listCheck(agent, true)).allowed).toBe(false);
  });

  it.each([true, false])(
    'refuses a relative write when nothing says where the call runs, Full %s',
    async (full) => {
      expect((await listCheck(null, full, 'echo x > out.txt')).allowed).toBe(false);
      expect((await listCheck(null, full, `echo x > ${work}/out.txt`)).allowed).toBe(true);
    }
  );
});

describe('OpenCode’s and Doe’s shell check when the check gives no answer', () => {
  const answer = (check: ShellChecker, full: boolean, raisesCard = true, command = 'ls') =>
    checkShellProtectedWrites({
      command,
      roots: { cwd: work, data, home, accounts: [], agentFolders: [work], agentHomes: [agent] },
      full,
      raisesCard,
      runtime: 'doe',
      check,
    });
  const throws: ShellChecker = async () => {
    throw new Error('made-up failure');
  };
  const failed: ShellChecker = async () => ({ outcome: 'failed' });
  const neverStarted: ShellChecker = async () => ({ outcome: 'unavailable', told: false });

  it.each([true, false])('refuses a check that throws or fails, Full %s', async (full) => {
    expect((await answer(throws, full)).allowed).toBe(false);
    expect((await answer(failed, full)).allowed).toBe(false);
  });

  it('refuses at Full when the check never started, and leaves it to the card below', async () => {
    expect((await answer(neverStarted, true)).allowed).toBe(false);
    expect((await answer(neverStarted, false)).allowed).toBe(true);
  });

  it('refuses below Full when no card would be raised', async () => {
    expect((await answer(neverStarted, false, false)).allowed).toBe(false);
  });

  it.each([SETUP_WRITE, 'cat ~/.dork/config.json', 'rm -rf .dork/plugins'])(
    'refuses below Full a command naming a protected or setup file: %s',
    async (command) => {
      expect((await answer(neverStarted, false, true, command)).allowed).toBe(false);
    }
  );

  it('raises a card for a shell call at every mode but Full, on Doe and OpenCode', () => {
    for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk', 'auto']) {
      expect(resolveApprovalDecision(mode, 'other')).toBe('ask');
      expect(openCodeDecision(mode as never, 'bash')).toBe('ask');
    }
    expect(resolveApprovalDecision('bypassPermissions', 'other')).toBe('auto-approve');
    expect(openCodeDecision('bypassPermissions', 'bash')).toBe('auto-approve');
  });
});

describe('where an OpenCode `bash` call starts', () => {
  const turn = { cwd: '/made-up/turn', directory: '/made-up/session' };

  it.each([
    [{ dorkosWorkdir: null }, '/made-up/session'],
    [{ dorkosWorkdir: '' }, '/made-up/session'],
    [{ dorkosWorkdir: 'sub' }, '/made-up/session/sub'],
    [{ dorkosWorkdir: '../other' }, '/made-up/other'],
    [{ dorkosWorkdir: '/made-up/abs' }, '/made-up/abs'],
    [{}, null],
    [{ dorkosWorkdir: 7 }, null],
  ])('%j starts in %s', (input, start) => {
    expect(shellStartFolder(input, turn)).toBe(start);
  });

  it('carries the call’s workdir on its ask, and says nothing when the call wasn’t seen', () => {
    const ask = (input?: Record<string, unknown>, started = input !== undefined) => {
      const nativeToolInputs = new Map<string, NativeToolInput>();
      if (input) {
        const state = started ? toolStateRunning(input) : toolStatePending(input);
        noteToolInput(
          nativeToolInputs,
          toolPart('oc', 'call', 'bash', state, { messageID: 'message' })
        );
      }
      const mapped = mapPermissionAsked(
        {
          id: 'ask',
          sessionID: 'oc',
          permission: 'bash',
          patterns: ['ls'],
          metadata: {},
          tool: { messageID: 'message', callID: 'call' },
        },
        {
          pendingPermissionSessions: new Map(),
          nativeToolInputs,
        }
      );
      return JSON.parse((mapped[0]!.data as { input: string }).input) as Record<string, unknown>;
    };
    expect(ask({ command: 'ls', workdir: 'sub' })).toMatchObject({ dorkosWorkdir: 'sub' });
    expect(ask({ command: 'ls' })).toMatchObject({ dorkosWorkdir: null });
    expect(ask()).not.toHaveProperty('dorkosWorkdir');
    // Only the call's empty pending input seen: the ask came before the rest (Security F1).
    expect(ask({}, false)).not.toHaveProperty('dorkosWorkdir');
    // A command seen while the call's input is still being written.
    expect(ask({ command: 'ls' }, false)).not.toHaveProperty('dorkosWorkdir');
  });
});

describe('a call whose folder is not known (Security F2)', () => {
  const unknown = { ...roots, start: null };
  it.each([
    ['a relative path', 'echo x > a'],
    ['a relative wildcard', 'rm *.txt'],
    ['a climb with ..', 'echo x > ../a'],
    ['after cd ..', 'cd .. && echo x > a'],
    ['after pushd ..', 'pushd .. && echo x > a'],
    ['after cd -', 'cd /tmp && cd - && echo x > a'],
  ])('refuses %s', (_form, command) => {
    expect(shellWriteVerdict(command, unknown)).toBe('unreadable');
  });

  it.each([
    ['an absolute path', `echo x > ${work}/a`],
    ['a relative path after a cd to an absolute folder', `cd ${work} && echo x > a`],
    ['a relative path after cd home', 'cd && echo x > a'],
  ])('lets %s go on', (_form, command) => {
    expect(shellWriteVerdict(command, unknown)).toBe('none');
  });
});

describe('where an OpenCode call really runs (Security S1)', () => {
  it('measures from the real folder a linked workdir points to', () => {
    const real = path.join(root, 'real-session');
    mkdirSync(real);
    symlinkSync(real, path.join(root, 'linked-session'));
    const turn = { cwd: work, directory: path.join(root, 'linked-session') };
    expect(shellStartFolder({ dorkosWorkdir: null }, turn)).toBe(real);
  });
});

describe('a write that climbs out of a link with ..', () => {
  it('is unclear, since the shell climbs from where the link points', () => {
    const inside = path.join(agent, 'deep');
    mkdirSync(inside, { recursive: true });
    symlinkSync(inside, path.join(work, 'lnk'));
    const command = 'echo x > lnk/../.claude/settings.json';
    // As written it looks like a file next to the link; the shell writes the agent's settings.
    expect(shellWriteVerdict(command, roots)).toBe('none');
    expect(refusalDetail(command, { ...roots, unclearRefuses: true }, 'none')).toEqual({
      write: 'unclear',
      why: 'unmodelled-form',
    });
  });

  it('is unclear when a variable spells the link, as the shell expands it first', () => {
    const command = `L=${path.join(work, 'lnk')}; echo x > $L/../.claude/settings.json`;
    expect(refusalDetail(command, { ...roots, unclearRefuses: true }, 'none')).toEqual({
      write: 'unclear',
      why: 'unmodelled-form',
    });
  });

  it('leaves a climb out of a real folder alone', () => {
    mkdirSync(path.join(work, 'real-dir'), { recursive: true });
    const command = 'echo x > real-dir/../notes.txt';
    expect(refusalDetail(command, { ...roots, unclearRefuses: true }, 'none')).toEqual({
      write: 'none',
    });
  });
});
