/**
 * Every runtime's guard path runs the same rows (`shell-guard-conformance-rows.ts`) and answers
 * them the same way: Claude Code's `PreToolUse` hook, and the shell check OpenCode and Doe call.
 * The rule for writes it can't read exactly (`exact-targets.ts`) is checked row by row too, while
 * nothing refuses on it.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { checkShellProtectedWrites } from '../../../shared/policy/shell-protected-writes.js';
import { unclearWrite } from '../exact-targets.js';
import type { ShellChecker } from '../guard-host.js';
import { checkShellCall } from '../refusal-words.js';
import type { ShellGuardRoots } from '../shell-check.js';
import { launchShell } from '../shell-guard-launch.js';
import { createShellPathGuardHook, SHELL_UNCLEAR_DENY_REASON } from '../shell-path-guard.js';
import { SHELL_WRITE_VERDICTS, type ShellWriteVerdict } from '../verdict.js';
import { CONFORMANCE_ROWS, type ConformanceRow } from './shell-guard-conformance-rows.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-conformance-')));
const home = path.join(root, 'home');
const data = path.join(root, 'data');
const agent = path.join(data, 'agents', 'scout');
const work = path.join(root, 'work');
for (const folder of [home, path.join(agent, '.claude'), work])
  mkdirSync(folder, { recursive: true });
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome: data,
  home,
  accounts: [],
  // Shell-owned names a launch's environment may hold.
  env: { HOME: home, TMPDIR: '/tmp/', OLDPWD: agent, _: '/x' },
  agentHomes: () => [agent],
};

// OpenCode and Doe read the agent's shell env from this process; give it the same temp folder
// Claude Code's launch has, so every path answers the same rows alike on every system.
vi.stubEnv('TMPDIR', roots.env.TMPDIR);

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** The check in this process, as the guard's own process runs it. */
const inProcess: ShellChecker = async (command, where, reads) => ({
  outcome: 'checked',
  ...(await checkShellCall(command, where, reads)),
});

/** Claude Code's folders as its launch sets them: the whole list on, the rule on, zsh. */
const launched: ShellGuardRoots = {
  ...roots,
  protectedWrites: true,
  unclearRefuses: true,
  shell: launchShell({ SHELL: '/bin/zsh' }),
};

/** A check that answers one write verdict, whatever the command. */
const answering =
  (write: ShellWriteVerdict): ShellChecker =>
  async () => ({ outcome: 'checked', write, reaches: false });

/** One runtime's guard path: whether it lets a command run, and the reason when it doesn't. */
type GuardPath = (
  command: string,
  check: ShellChecker
) => Promise<{ allowed: boolean; reason?: string }>;

const claudeCode: GuardPath = async (command, check) => {
  const hook = createShellPathGuardHook({ permissionMode: 'bypassPermissions' } as never, {
    check,
    roots: () => launched,
    recordRefusal: vi.fn(),
    log: { info: () => {}, warn: () => {} },
  });
  const result = (await hook(
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
      tool_use_id: 'toolu_1',
      cwd: roots.cwd,
    } as unknown as HookInput,
    undefined,
    { signal: new AbortController().signal }
  )) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
  const out = result.hookSpecificOutput;
  return out?.permissionDecision === 'deny'
    ? { allowed: false, reason: out.permissionDecisionReason }
    : { allowed: true };
};

const listCheck =
  (runtime: 'opencode' | 'doe'): GuardPath =>
  async (command, check) => {
    const verdict = await checkShellProtectedWrites({
      command,
      roots: { cwd: work, data, home, accounts: [], agentFolders: [work], agentHomes: [agent] },
      full: true,
      raisesCard: true,
      runtime,
      check,
    });
    return verdict.allowed ? { allowed: true } : { allowed: false, reason: verdict.reason };
  };

/** Every guard path, by the runtime it stands for and the file that calls it. */
const PATHS: { runtime: string; caller: string; guard: GuardPath }[] = [
  {
    runtime: 'claude-code',
    caller: 'claude-code/shell-guard/shell-guard-launch.ts',
    guard: claudeCode,
  },
  {
    runtime: 'opencode',
    caller: 'opencode/messaging/ask-guards.ts',
    guard: listCheck('opencode'),
  },
  { runtime: 'doe', caller: 'doe/approvals.ts', guard: listCheck('doe') },
];

const folders = { agent, data };
const label = (row: ConformanceRow) => row.form;

describe.each(PATHS)('the $runtime guard path', ({ guard }) => {
  it.each(CONFORMANCE_ROWS.map((row) => [label(row), row] as const))(
    'answers %s as every runtime does',
    async (_form, row) => {
      // A row about one call's own folder or shell is the rule's alone, below.
      if (row.call) return;
      const refused = row.today !== 'allow' || row.rule !== 'exact';
      const { allowed } = await guard(row.command(folders), inProcess);
      expect(allowed).toBe(!refused);
    }
  );

  it.each(SHELL_WRITE_VERDICTS.map((write) => [write] as const))(
    'answers the %s verdict: only `none` runs',
    async (write) => {
      const { allowed, reason } = await guard('true', answering(write));
      expect(allowed).toBe(write === 'none');
      if (write === 'unclear') expect(reason).toBe(SHELL_UNCLEAR_DENY_REASON);
    }
  );
});

describe('the rule for writes it can’t read exactly', () => {
  it.each(CONFORMANCE_ROWS.map((row) => [label(row), row] as const))('%s', (_form, row) => {
    const why = unclearWrite(row.command(folders), roots, row.call);
    expect(why ?? 'exact').toBe(row.rule);
  });
});

describe('the suite covers every runtime that calls the guard', () => {
  const runtimes = path.resolve(import.meta.dirname, '../../..');
  /** Every non-test source file under `runtimes/` that starts a guard path. */
  const callers = (): string[] => {
    const found: string[] = [];
    const walk = (folder: string) => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
        } else if (entry.name.endsWith('.ts')) {
          const text = readFileSync(full, 'utf8');
          if (/\b(createShellPathGuardHook|checkShellProtectedWrites)\(/.test(text)) {
            const relative = path.relative(runtimes, full).split(path.sep).join('/');
            if (!/(shell-path-guard|shell-protected-writes)\.ts$/.test(relative))
              found.push(relative);
          }
        }
      }
    };
    walk(runtimes);
    return found.sort();
  };

  it('runs a path for each file that calls one', () => {
    expect(callers()).toEqual(PATHS.map((one) => one.caller).sort());
  });
});
