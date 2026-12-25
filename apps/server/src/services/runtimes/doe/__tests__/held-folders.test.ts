/**
 * A held Doe turn may not change a folder whose code runs with no click (DOR-5023): every
 * dev-linked folder and every mini apps folder, by a file write or by the shell, in every mode.
 * Doe has no hooks; every call it makes reaches DorkOS's approval channel, so it is refused there,
 * and each refusal is recorded in Activity with the hold that applied. A turn that isn't held is
 * unchanged.
 *
 * @vitest-environment node
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents } from '@dorkos/db';
import type { ToolContext, ToolDescriptor } from '@dorkos/doe';
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import { DEV_LINKS_FILE } from '@dorkos/shared/marketplace-schemas';
import { setUpScopedAuditTrail } from '../../../record/audit/__tests__/tool-use-harness.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { holdTestTurnRules, testRunOpts } from '../../../../__tests__/setup/turn-rules-wiring.js';
import { recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { noteRoomTurnWords } from '../../../core/turn-power/outside-words.js';
import { heldRefusalReason } from '../../claude-code/audit-tool-hooks.js';
import { ownExtensionsReadOnlyMessage } from '../../claude-code/folder-settings/agent-extensions-deny.js';
import { devLinkReadOnlyMessage } from '../../claude-code/folder-settings/dev-link-deny.js';
import type { ShellChecker } from '../../claude-code/shell-guard/guard-host.js';
import { answerFrom } from '../../claude-code/shell-guard/guard-protocol.js';
import { checkShellCall } from '../../claude-code/shell-guard/refusal-words.js';
import { SHELL_WRITE_DENY_REASON } from '../../claude-code/shell-guard/shell-path-guard.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../claude-code/runtime-constants.js';
import { DoeApprovals } from '../approvals.js';
import { collect, controls, makeRuntime, projectDir } from './runtime-fixture.js';

const CEILING: TurnPermissionCeiling = { asks: 'always', reach: 'edit' };

/** The guard's check in this process, through the wire's filter, as the child answers. */
const shellCheck: ShellChecker = async (command, where, reads) => {
  const answer = await checkShellCall(command, where, reads);
  return { outcome: 'checked', ...answerFrom({ type: 'answer', id: 1, answer }, 1)! };
};

/** A tool by name, as the engine describes one. */
const tool = (name: string): ToolDescriptor => ({
  name,
  description: name,
  schema: {},
  execute: async () => ({ content: [] }),
});

/** Run one turn in `sessionId`, carrying `opts`, so its marks are recorded. */
async function ran(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'doe',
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

describe('a held Doe turn and the held-only folders', () => {
  let root: string;
  let dorkHome: string;
  let home: string;
  let other: string;
  let work: string;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'doe-held-')));
    dorkHome = path.join(root, 'dork');
    home = path.join(root, 'ana');
    other = path.join(root, 'bo');
    work = path.join(root, 'work', 'sample-plugin');
    vi.stubEnv('DORK_HOME', dorkHome);
    for (const folder of [
      path.join(home, '.dork', 'extensions', 'desk'),
      path.join(other, '.dork', 'extensions', 'board'),
      work,
      path.join(dorkHome, 'plugins'),
    ]) {
      await fs.mkdir(folder, { recursive: true });
    }
    initConfigManager(dorkHome);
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
  });
  afterEach(async () => {
    resetLiveOutsiderTurns();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  /** What the turn's approval channel answers for one call. */
  async function ask(
    sessionId: string,
    mode: string,
    name: string,
    args: Record<string, string>,
    ceiling?: TurnPermissionCeiling
  ) {
    const controller = new AbortController();
    const context: ToolContext = {
      sessionId,
      callId: `call-${sessionId}`,
      scope: 'child:builder',
      workingDirectory: home,
      signal: controller.signal,
      emit: () => {},
    };
    const channel = new DoeApprovals(shellCheck);
    const runId = testRunOpts().runId!;
    holdTestTurnRules({ sessionId, runId, ...(ceiling ? { permissionCeiling: ceiling } : {}) });
    const decision = await channel.callback(
      mode,
      () => {},
      controller.signal,
      false,
      new Set(),
      {
        cwd: home,
        data: dorkHome,
        home: root,
        accounts: [],
        agentFolders: [home],
        agentHomes: [home, other],
      },
      ceiling,
      runId
    )(tool(name), args, context);
    channel.close();
    return decision;
  }

  it('refuses a ceilinged turn’s write into a dev-linked folder, and records the hold', async () => {
    const db = setUpScopedAuditTrail();
    expect(
      await ask('held-1', 'default', 'write', { path: path.join(work, 'index.ts') }, CEILING)
    ).toEqual({ decision: 'deny', reason: devLinkReadOnlyMessage() });
    expect(db.select().from(auditEvents).all()).toEqual([
      expect.objectContaining({ outcome: 'refused', error: heldRefusalReason('limit') }),
    ]);
  });

  it('refuses a marked turn’s shell write into its own mini apps at Full, and records it', async () => {
    await ran('held-2', { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const db = setUpScopedAuditTrail();
    const target = path.join(home, '.dork', 'extensions', 'desk', 'server.js');
    expect(
      await ask('held-2', 'bypassPermissions', 'shell', { command: `echo x > ${target}` })
    ).toEqual({ decision: 'deny', reason: ownExtensionsReadOnlyMessage() });
    expect(db.select().from(auditEvents).all()).toEqual([
      expect.objectContaining({ outcome: 'refused', error: heldRefusalReason('mark') }),
    ]);
  });

  it('refuses a note-only turn’s relative edit into another agent’s mini apps', async () => {
    noteRoomTurnWords('held-3', true);
    const target = path.relative(home, path.join(other, '.dork', 'extensions', 'board', 'a.js'));
    expect(await ask('held-3', 'bypassPermissions', 'edit', { path: target })).toEqual({
      decision: 'deny',
      reason: SHELL_WRITE_DENY_REASON,
    });
  });

  it('hands a turn’s ceiling to its approval channel, so the turn is held', async () => {
    const runtime = makeRuntime();
    let decision: unknown;
    controls.get(runtime)!.run = async (request) => {
      decision = await request.approve!(
        tool('write'),
        { path: path.join(work, 'index.ts') },
        request.context
      );
      return { messages: [], scope: request.context.scope, stopReason: 'stop' };
    };
    runtime.ensureSession('held-turn', { cwd: projectDir, permissionMode: 'default' });
    await collect(
      runtime.sendMessage('held-turn', 'Hello', {
        cwd: projectDir,
        permissionMode: 'default',
        permissionCeiling: CEILING,
      })
    );
    expect(decision).toEqual({ decision: 'deny', reason: devLinkReadOnlyMessage() });
  });

  it('reads a write the way Doe resolves it, through a link before its parent steps', async () => {
    // A link in the working folder that points inside a held folder; `..` from it lands there too.
    await fs.symlink(path.join(home, '.dork', 'extensions', 'desk'), path.join(home, 'shortcut'));
    expect(
      await ask('held-link', 'default', 'write', { path: 'shortcut/../server.js' }, CEILING)
    ).toEqual({ decision: 'deny', reason: ownExtensionsReadOnlyMessage() });
  });

  it('leaves a turn that is not held alone', async () => {
    expect(
      await ask('open-1', 'bypassPermissions', 'write', { path: path.join(work, 'index.ts') })
    ).toBe('allow');
  });
});
