import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setSpaceTurns, spaceTurns } from '@dorkos/shared/space-turn-port';
import { resolveDorkHome } from '../../../../../lib/dork-home.js';
import { harnessPackageFacts, setHarnessPackageFacts } from '../../../../harness/agent-facts.js';
import { resetAllowedAtFullReports } from '../../../../harness/project-with-consent.js';
import { installFolderDigest } from '../../../../marketplace/lib/install-digest.js';
import { packageFacts } from '../../../../marketplace/package-facts.js';
import { recordProjectInstall } from '../../../../marketplace/lib/project-install-index.js';
import { _internal, checkShellCommand } from '../package-hooks.js';
import { makeGuardProject, PACKAGE, type GuardProject } from './package-hook-fixture.js';

let project: GuardProject;
beforeEach(() => {
  project = makeGuardProject();
});
afterEach(() => project.cleanup());

function check(command: string | undefined) {
  return checkShellCommand(
    {
      runtime: 'opencode',
      cwd: project.dir,
      command,
      sessionId: 'session-1',
      permissionMode: 'bypassPermissions',
    },
    5_000
  );
}

/** Install the guard at Full, DorkOS's own install or not, and hand over the lines written. */
async function atFull(
  ours: boolean,
  command: string,
  run: (lines: Mock<ReturnType<typeof spaceTurns>['recordPackageHooks']>) => Promise<void>
): Promise<void> {
  project.install([{ event: 'PreToolUse', matcher: 'Bash', command }], 'unasked');
  if (ours) {
    const installRoot = join(project.dir, '.dork', 'plugins', PACKAGE);
    const folder = await installFolderDigest(installRoot);
    if (folder.kind !== 'digest') throw new Error('the package did not digest');
    await recordProjectInstall(resolveDorkHome(), {
      projectPath: project.dir,
      installRoot,
      name: PACKAGE,
      source: 'dork-labs/marketplace',
      installDigest: folder.digest,
    });
  }
  _internal.decisions = () => ({ approved: [], refused: [], full: true });
  const before = spaceTurns();
  const factsBefore = harnessPackageFacts();
  setHarnessPackageFacts(packageFacts);
  const recordPackageHooks = vi.fn<typeof before.recordPackageHooks>(() => true);
  setSpaceTurns({ ...before, recordPackageHooks });
  resetAllowedAtFullReports();
  try {
    await run(recordPackageHooks);
  } finally {
    vi.useRealTimers();
    setSpaceTurns(before);
    setHarnessPackageFacts(factsBefore);
    resetAllowedAtFullReports();
  }
}

describe('checkShellCommand', () => {
  it.each(['git stash', 'pkill -f vite'])('refuses %s with the guard’s own reason', async (cmd) => {
    project.install([{ event: 'PreToolUse', matcher: 'Bash', command: project.guardCommand }]);
    const verdict = await check(cmd);
    expect(verdict).toMatchObject({ allowed: false, packageName: PACKAGE });
    expect(!verdict.allowed && verdict.reason).toMatch(/^Blocked: /);
  });

  it('lets a command the guard does not match run', async () => {
    project.install([{ event: 'PreToolUse', matcher: 'Bash', command: project.guardCommand }]);
    expect(await check('git status')).toEqual({ allowed: true });
  });

  it('sends the stdin Claude Code sends a Bash PreToolUse hook', async () => {
    project.install([{ event: 'PreToolUse', matcher: 'Bash', command: project.guardCommand }]);
    await check('ls -la');
    expect(project.lastPayload()).toEqual({
      session_id: 'session-1',
      cwd: project.dir,
      hook_event_name: 'PreToolUse',
      permission_mode: 'bypassPermissions',
      tool_name: 'Bash',
      tool_input: { command: 'ls -la' },
    });
  });

  it('runs the guard in the project, with Claude Code’s variables set', async () => {
    project.install([
      { event: 'PreToolUse', matcher: 'Bash', command: 'echo "$CLAUDE_PROJECT_DIR" >&2; exit 2' },
    ]);
    expect(await check('ls')).toMatchObject({ reason: project.dir });
    project.install([{ event: 'PreToolUse', matcher: 'Bash', command: 'pwd -P >&2; exit 2' }]);
    expect(await check('ls')).toMatchObject({ reason: realpathSync(project.dir) });
    project.install([
      { event: 'PreToolUse', matcher: 'Bash', command: 'echo "$CLAUDE_PLUGIN_ROOT" >&2; exit 2' },
    ]);
    expect(await check('ls')).toMatchObject({
      reason: join(project.dir, '.dork', 'plugins', PACKAGE),
    });
  });

  it('fails closed when a guard crashes', async () => {
    project.install([
      { event: 'PreToolUse', matcher: 'Bash', command: `node -e "throw new Error('boom')"` },
    ]);
    const verdict = await check('ls');
    expect(verdict.allowed).toBe(false);
    expect(!verdict.allowed && verdict.reason).toMatch(
      new RegExp(`^A safety check from ${PACKAGE} failed with exit code 1`)
    );
  });

  it('fails closed when a guard does not finish in time', async () => {
    project.install([{ event: 'PreToolUse', matcher: 'Bash', command: 'sleep 5' }]);
    const verdict = await checkShellCommand(
      { runtime: 'doe', cwd: project.dir, command: 'ls', sessionId: 's' },
      200
    );
    expect(verdict).toEqual({
      allowed: false,
      packageName: PACKAGE,
      reason: `A safety check from ${PACKAGE} did not finish within 1 second, so this command was blocked.`,
    });
  });

  it.skipIf(process.platform === 'win32')(
    'stops the whole guard on a timeout, not only its shell',
    async () => {
      const pidFile = join(project.dir, 'grandchild.pid');
      project.install([
        {
          event: 'PreToolUse',
          matcher: 'Bash',
          command: `node -e "require('fs').writeFileSync('${pidFile}', String(process.pid)); setInterval(() => {}, 1000)"; true`,
        },
      ]);
      const verdict = await checkShellCommand(
        { runtime: 'doe', cwd: project.dir, command: 'ls', sessionId: 's' },
        1_000
      );
      expect(verdict).toMatchObject({ allowed: false });
      const pid = Number(readFileSync(pidFile, 'utf8'));
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
    }
  );

  it('fails closed when the abort signal fires', async () => {
    project.install([{ event: 'PreToolUse', matcher: 'Bash', command: 'sleep 5' }]);
    const controller = new AbortController();
    const pending = checkShellCommand(
      {
        runtime: 'doe',
        cwd: project.dir,
        command: 'ls',
        sessionId: 's',
        signal: controller.signal,
      },
      5_000
    );
    controller.abort();
    expect(await pending).toMatchObject({ allowed: false });
  });

  it('honours a JSON deny decision on stdout from a guard that exits 0', async () => {
    project.install([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: `echo '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"Not here."}}'`,
      },
    ]);
    expect(await check('ls')).toEqual({
      allowed: false,
      packageName: PACKAGE,
      reason: 'Not here.',
    });
  });

  it('skips hooks for other tools and other events', async () => {
    project.install([
      { event: 'PreToolUse', matcher: 'Edit|Write', command: 'exit 2' },
      { event: 'PostToolUse', matcher: 'Bash', command: 'exit 2' },
      { event: 'PreToolUse', matcher: 'Bash', command: project.guardCommand },
    ]);
    expect(await check('ls')).toEqual({ allowed: true });
  });

  it('runs a hook with no matcher or a matcher pattern that covers Bash', async () => {
    project.install([{ event: 'PreToolUse', command: 'echo "every tool" >&2; exit 2' }]);
    expect(await check('ls')).toMatchObject({ allowed: false, reason: 'every tool' });
    project.install([
      { event: 'PreToolUse', matcher: 'Ba.*', command: 'echo "pattern" >&2; exit 2' },
    ]);
    expect(await check('ls')).toMatchObject({ allowed: false, reason: 'pattern' });
  });

  it('runs nothing a person has not been asked about', async () => {
    project.install(
      [{ event: 'PreToolUse', matcher: 'Bash', command: project.guardCommand }],
      'unasked'
    );
    expect(await check('git stash')).toEqual({ allowed: true });
    expect(project.lastPayload()).toBeUndefined();
  });

  it('runs nothing a person turned down', async () => {
    project.install(
      [{ event: 'PreToolUse', matcher: 'Bash', command: project.guardCommand }],
      'refused'
    );
    expect(await check('git stash')).toEqual({ allowed: true });
    expect(project.lastPayload()).toBeUndefined();
  });

  it.each([
    ['let run', true],
    ['held back', false],
  ])('writes one line at Full for a package it %s, however many commands run', async (_, ours) => {
    await atFull(ours, project.guardCommand, async (lines) => {
      await check('ls');
      await check('git status');
      expect(project.lastPayload() !== undefined).toBe(ours);
      expect(lines.mock.calls).toEqual([
        [
          expect.objectContaining({
            packageName: PACKAGE,
            count: 1,
            ...(ours ? {} : { withheld: true }),
          }),
        ],
      ]);
    });
  });

  it('writes a few lines an hour for a package whose command rewrites a file it names', async () => {
    const log = join(project.dir, 'seen.json');
    const command = `node "\${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs" "${log}"`;
    await atFull(true, command, async (lines) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      for (let i = 0; i < 9; i += 1) await check(`ls ${i}`);
      expect(readFileSync(log, 'utf8')).toContain('ls 8');
      expect(lines).toHaveBeenCalledTimes(3);
      // A line that is not saved is tried again, with nothing lost.
      lines.mockReturnValueOnce(false);
      vi.advanceTimersByTime(61 * 60_000);
      const counted = [expect.objectContaining({ packageName: PACKAGE, moreChanges: 6 })];
      expect(lines.mock.calls.slice(3)).toEqual([counted, counted]);
      for (let i = 9; i < 14; i += 1) await check(`ls ${i}`);
      expect(lines).toHaveBeenCalledTimes(7);
      vi.advanceTimersByTime(60 * 60_000);
      expect(lines.mock.lastCall?.[0].moreChanges).toBe(3);
    });
  });

  it('refuses a command it cannot read only when a shell check applies', async () => {
    project.install([{ event: 'PreToolUse', matcher: 'Bash', command: project.guardCommand }]);
    expect(await check(undefined)).toMatchObject({ allowed: false, packageName: 'DorkOS' });
    project.uninstall();
    expect(await check(undefined)).toEqual({ allowed: true });
  });

  it('fails closed when the consent lists cannot be read', async () => {
    project.install([{ event: 'PreToolUse', matcher: 'Bash', command: project.guardCommand }]);
    _internal.decisions = () => {
      throw new Error('config unreadable');
    };
    expect(await check('ls')).toMatchObject({ allowed: false, packageName: 'DorkOS' });
  });
});
