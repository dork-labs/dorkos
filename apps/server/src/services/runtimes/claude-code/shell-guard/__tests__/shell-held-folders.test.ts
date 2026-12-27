/**
 * A held turn's shell is kept out of the folders whose code runs with no click (DOR-5023): every
 * dev-linked folder and every mini apps folder. The file tools have been kept out since DOR-4896
 * and Security S1 on #3280; the shell went unchecked. A turn that is not held is unchanged.
 *
 * @vitest-environment node
 */
import { heldTestSession } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import { DEV_LINKS_FILE } from '@dorkos/shared/marketplace-schemas';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtime-constants.js';
import { initConfigManager } from '../../../../core/config-manager.js';
import {
  aliasTurnLevel,
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { noteRoomTurnWords } from '../../../../core/turn-power/outside-words.js';
import { ownExtensionsReadOnlyMessage } from '../../folder-settings/agent-extensions-deny.js';
import { devLinkReadOnlyMessage } from '../../folder-settings/dev-link-deny.js';
import type { ShellChecker } from '../guard-host.js';
import { answerFrom } from '../guard-protocol.js';
import { heldRefusalReason } from '../../audit-tool-hooks.js';
import { checkShellCall } from '../refusal-words.js';
import { heldLaunchRoots, type ShellGuardLaunch } from '../shell-guard-launch.js';
import { createShellPathGuardHook, SHELL_WRITE_DENY_REASON } from '../shell-path-guard.js';

const CEILING = { turnPermissionCeiling: { asks: 'always', reach: 'edit' } } as const;

/** The check in this process, as the guard's child runs it, through the wire's filter. */
const check: ShellChecker = async (command, where, reads) => {
  const answer = await checkShellCall(command, where, reads);
  return { outcome: 'checked', ...answerFrom({ type: 'answer', id: 1, answer }, 1)! };
};

/** Run one turn in `sessionId`, carrying `opts`, so its marks are recorded. */
async function ran(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

describe('a held turn’s shell and the held-only folders', () => {
  let root: string;
  let dorkHome: string;
  let home: string;
  let other: string;
  let work: string;
  let refusals: Array<{ verdict: string; heldBy?: string }>;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'shell-held-')));
    dorkHome = path.join(root, 'dork');
    home = path.join(root, 'ana');
    other = path.join(root, 'bo');
    work = path.join(root, 'work', 'sample-plugin');
    vi.stubEnv('DORK_HOME', dorkHome);
    initConfigManager(dorkHome);
    for (const folder of [
      path.join(home, '.dork', 'extensions', 'desk'),
      path.join(other, '.dork', 'extensions', 'board'),
      work,
      path.join(dorkHome, 'plugins'),
    ]) {
      await fs.mkdir(folder, { recursive: true });
    }
    const slot = path.join(dorkHome, 'plugins', 'sample-plugin');
    await fs.symlink(work, slot);
    await fs.mkdir(path.dirname(path.join(dorkHome, DEV_LINKS_FILE)), { recursive: true });
    await fs.writeFile(
      path.join(dorkHome, DEV_LINKS_FILE),
      JSON.stringify({
        version: 1,
        links: [
          {
            name: 'sample-plugin',
            type: 'plugin',
            scope: 'global',
            slot,
            target: work,
            linkedAt: '2026-11-21T00:00:00.000Z',
            linkedVia: 'app',
          },
        ],
      })
    );
    refusals = [];
  });
  afterEach(async () => {
    resetLiveOutsiderTurns();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  /** The guard hook one launch registers, for the turn `sessionId`. */
  function guard(fields: object, sessionId: string) {
    const session = heldTestSession(sessionId, { ...fields });
    const launch: ShellGuardLaunch = {
      cwd: home,
      accountRoot: path.join(root, 'claude'),
      env: {},
      registry: { listWithPaths: () => [{ projectPath: home }, { projectPath: other }] as never },
      agentHome: home,
      audit: { sessionId, turn: { cwd: home } },
    };
    return createShellPathGuardHook(session as never, {
      roots: heldLaunchRoots(session as never, launch),
      check,
      recordRefusal: (refusal) => refusals.push(refusal),
      log: { info: () => {}, warn: () => {} },
    });
  }

  /** What the hook answers for one shell command: its decision and reason, or none. */
  async function run(hook: ReturnType<typeof guard>, command: string) {
    const result = (await hook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command },
        tool_use_id: 'toolu_1',
        cwd: home,
      } as unknown as HookInput,
      'toolu_1',
      { signal: new AbortController().signal }
    )) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    return result.hookSpecificOutput;
  }

  it('refuses a ceilinged turn’s shell write into a dev-linked folder, and records it', async () => {
    const hook = guard(CEILING, 'held-1');
    const answer = await run(hook, `echo x > ${path.join(work, 'index.ts')}`);
    expect(answer).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: devLinkReadOnlyMessage(),
    });
    // Through the slot link too.
    expect(
      (await run(hook, `touch ${path.join(dorkHome, 'plugins', 'sample-plugin', 'a.ts')}`))
        ?.permissionDecision
    ).toBe('deny');
    expect(refusals.map((one) => [one.verdict, one.heldBy])).toEqual([
      ['writes', 'limit'],
      ['writes', 'limit'],
    ]);
  });

  it('refuses a held turn’s shell write whichever id the turn is known by', async () => {
    // Marked under the launch id after the runtime id is known.
    const hook = guard({ sdkSessionId: 'held-ids-sdk' }, 'held-ids-launch');
    markRunningTurnOutsider('held-ids-launch');
    expect((await run(hook, `echo x > ${path.join(work, 'a.ts')}`))?.permissionDecision).toBe(
      'deny'
    );

    // And marked under the runtime id.
    const later = guard({ sdkSessionId: 'held-ids-sdk-2' }, 'held-ids-launch-2');
    aliasTurnLevel('held-ids-launch-2', 'held-ids-sdk-2');
    markRunningTurnOutsider('held-ids-sdk-2');
    expect((await run(later, `echo x > ${path.join(work, 'b.ts')}`))?.permissionDecision).toBe(
      'deny'
    );
  });

  it('refuses a marked turn’s shell write into its own mini apps folder, in each spelling it reads', async () => {
    await ran('held-2', { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const hook = guard({}, 'held-2');
    for (const command of [
      `cp /etc/hosts ${path.join(home, '.dork', 'extensions', 'desk', 'server.js')}`,
      // Another letter case names the same folder only on a disk that ignores case.
      ...(process.platform === 'darwin' || process.platform === 'win32'
        ? [`echo x > ${path.join(home, '.Dork', 'Extensions', 'desk', 'index.js')}`]
        : []),
      `rm -rf ${path.join(home, '.dork')}`,
      `sed -i '' s/a/b/ .dork/extensions/desk/index.js`,
    ]) {
      expect(await run(hook, command), command).toMatchObject({
        permissionDecision: 'deny',
        permissionDecisionReason: ownExtensionsReadOnlyMessage(),
      });
    }
  });

  it('refuses a note-only turn’s shell write into another agent’s mini apps folder', async () => {
    noteRoomTurnWords('held-3', true);
    const hook = guard({}, 'held-3');
    expect(
      await run(hook, `echo x > ${path.join(other, '.dork', 'extensions', 'board', 'a.js')}`)
    ).toMatchObject({
      permissionDecision: 'deny',
      permissionDecisionReason: SHELL_WRITE_DENY_REASON,
    });
    expect(refusals.map((one) => one.heldBy)).toEqual(['note']);
  });

  it('refuses a marked turn’s copy into its own mini apps at Accept edits (DOR-5023)', async () => {
    await ran('held-7', { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const hook = guard({ permissionMode: 'acceptEdits' }, 'held-7');
    const source = path.join(root, 'server.js');
    await fs.writeFile(source, 'x');
    expect(
      await run(hook, `cp ${source} ${path.join(home, '.dork', 'extensions', 'desk', 'server.js')}`)
    ).toMatchObject({ permissionDecision: 'deny' });
    expect(refusals.map((one) => one.heldBy)).toEqual(['mark']);
  });

  it('refuses a folder copied or unpacked onto a folder above a held one (DOR-5023)', async () => {
    const source = path.join(root, 'incoming');
    await fs.mkdir(path.join(source, '.dork', 'extensions', 'desk'), { recursive: true });
    const hook = guard(CEILING, 'held-5');
    for (const command of [
      `cp -R ${path.join(source, '.dork')} ${home}/`,
      `rsync -a ${source}/ ${home}/`,
      `tar -xf ${path.join(root, 'a.tar')} -C ${path.join(home, '.dork')}`,
      `unzip ${path.join(root, 'a.zip')} -d ${path.dirname(work)}`,
    ]) {
      expect((await run(hook, command))?.permissionDecision, command).toBe('deny');
    }
    // A file copied beside a held folder lands nowhere near it.
    await fs.writeFile(path.join(source, 'notes.md'), 'x');
    expect(await run(hook, `cp ${path.join(source, 'notes.md')} ${home}/`)).toBeUndefined();
  });

  it('stays held for the launch once a call was held, as the file tools do (DOR-5023)', async () => {
    noteRoomTurnWords('held-6', true);
    const hook = guard({}, 'held-6');
    const write = `echo x > ${path.join(work, 'index.ts')}`;
    expect((await run(hook, write))?.permissionDecision).toBe('deny');
    // A later, clean turn clears the note; a helper the held turn started may still run.
    noteRoomTurnWords('held-6', false);
    expect((await run(hook, write))?.permissionDecision).toBe('deny');
  });

  it('counts a held turn’s git command in a held folder as a write, unless it only reads (DOR-5023)', async () => {
    const hook = guard(CEILING, 'held-git');
    for (const command of [
      `git -C ${work} reset --hard HEAD~1`,
      `cd ${work} && git pull`,
      `git -C ${work} stash pop`,
      `git --work-tree=${work} checkout main`,
      `git --work-tree ${work} merge topic`,
      `GIT_WORK_TREE=${work} git rebase main`,
      `git -c core.worktree=${work} cherry-pick abc123`,
      `git --git-dir=${path.join(work, '.git')} am patch.mbox`,
      `git -C ${path.join(dorkHome, 'plugins', 'sample-plugin')} switch other`,
    ]) {
      expect(await run(hook, command), command).toMatchObject({
        permissionDecision: 'deny',
        permissionDecisionReason: devLinkReadOnlyMessage(),
      });
    }
    for (const command of [
      `git -C ${work} status`,
      `git -C ${work} log --oneline`,
      `git -C ${work} diff HEAD`,
      `git -C ${work} branch --list`,
      `git -C ${work} tag -l 'v*'`,
      `git -C ${root} reset --hard HEAD`,
    ]) {
      expect(await run(hook, command), command).toBeUndefined();
    }
    // A turn that isn't held runs it as before.
    expect(await run(guard({}, 'open-git'), `git -C ${work} reset --hard HEAD~1`)).toBeUndefined();
  });

  it('names each hold in the audit line (DOR-5023)', async () => {
    const write = `echo x > ${path.join(work, 'index.ts')}`;
    await run(guard({ turnPermissionCeiling: 'runtime-default' }, 'held-stranger'), write);
    await run(
      guard({ backgroundPermissionCeiling: CEILING.turnPermissionCeiling }, 'held-bg'),
      write
    );
    expect(refusals.map((one) => one.heldBy)).toEqual(['stranger', 'background']);
    expect(heldRefusalReason('stranger')).toBe(
      'Refused: It changes a folder whose code runs without asking, and this turn was started by someone this chat doesn’t know.'
    );
    expect(heldRefusalReason('limit')).toBe(
      'Refused: It changes a folder whose code runs without asking, and this turn runs with less permission than this chat allows.'
    );
  });

  it('reads a relative git -C once, from the folder the command starts in (DOR-5023)', async () => {
    await fs.mkdir(path.join(work, 'sub'), { recursive: true });
    await fs.mkdir(path.join(path.dirname(work), 'x'), { recursive: true });
    const hook = guard(CEILING, 'held-git-c');
    for (const command of [
      `cd ${path.join(work, 'sub')} && git -C .. reset --hard`,
      `cd ${path.join(path.dirname(work), 'x')} && git -C .. --work-tree=sample-plugin reset --hard`,
    ]) {
      expect(await run(hook, command), command).toMatchObject({
        permissionDecision: 'deny',
        permissionDecisionReason: devLinkReadOnlyMessage(),
      });
    }
  });

  it('counts the files git writes by name into a held folder, from any repo (DOR-5023)', async () => {
    const hook = guard(CEILING, 'held-git-out');
    for (const command of [
      `git -C ${root} diff --output=${path.join(work, 'x.js')}`,
      `git -C ${root} format-patch -o ${work} HEAD~1`,
      `git -C ${root} bundle create ${path.join(work, 'all.bundle')} --all`,
      `git --no-pager -C ${work} diff --output=x.js`,
      `git -p -C ${work} format-patch -o . HEAD~1`,
    ]) {
      expect((await run(hook, command))?.permissionDecisionReason, command).toBe(
        devLinkReadOnlyMessage()
      );
    }
    expect(
      await run(hook, `git -C ${root} diff --output=${path.join(root, 'x.diff')}`)
    ).toBeUndefined();
  });

  it('reads program text git is handed as a one-liner, whatever the work tree (DOR-5023)', async () => {
    const hook = guard(CEILING, 'held-git-prog');
    const plant = `cp /etc/hosts ${path.join(work, 'a.js')}`;
    for (const [named, plain] of [
      [`git -C ${root} -c core.pager="${plant}" log`, `git -C ${root} -c core.pager=less log`],
      [`GIT_PAGER="${plant}" git -C ${root} log`, `GIT_PAGER=less git -C ${root} log`],
      [`git -C ${root} grep -O"${plant}" needle`, `git -C ${root} grep -Oless needle`],
    ] as const) {
      expect((await run(hook, named))?.permissionDecisionReason, named).toBe(
        devLinkReadOnlyMessage()
      );
      expect(await run(hook, plain), plain).toBeUndefined();
    }
    // A folder of git programs can't be read, so a held turn may not name one.
    expect((await run(hook, `GIT_EXEC_PATH=/tmp git -C ${root} status`))?.permissionDecision).toBe(
      'deny'
    );
    // A turn that isn't held runs it as before.
    expect(
      await run(guard({}, 'open-git-prog'), `GIT_PAGER="${plant}" git -C ${root} log`)
    ).toBeUndefined();
  });

  it('leaves a turn that is not held alone, and a held turn’s other writes', async () => {
    const open = guard({}, 'open-1');
    expect(await run(open, `echo x > ${path.join(work, 'index.ts')}`)).toBeUndefined();
    expect(
      await run(open, `echo x > ${path.join(home, '.dork', 'extensions', 'desk', 'a.js')}`)
    ).toBeUndefined();
    const held = guard(CEILING, 'held-4');
    expect(await run(held, `echo x > ${path.join(home, 'notes.md')}`)).toBeUndefined();
    expect(refusals).toEqual([]);
  });
});
