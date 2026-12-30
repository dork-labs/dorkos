/**
 * A held Codex turn may not change a folder whose code runs with no click (DOR-5023): every
 * dev-linked folder and every mini apps folder. The turn's profile lists them read-only when the
 * turn is held at launch, whether a ceiling, the outsider mark or the outside-words note holds it;
 * a file change Codex asks to approve there is refused with the hold read live, and recorded in
 * Activity; and no turn gets a session-wide yes there. A turn that isn't held is unchanged.
 *
 * @vitest-environment node
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchForEmptyTurn } from '@dorkos/shared/empty-stream-guard';
import { auditEvents } from '@dorkos/db';
import type { AgentRegistryPort, AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import { DEV_LINKS_FILE } from '@dorkos/shared/marketplace-schemas';
import { setUpScopedAuditTrail } from '../../../record/audit/__tests__/tool-use-harness.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { noteRoomTurnWords } from '../../../core/turn-power/outside-words.js';
import {
  heldEditNotice,
  heldEscalationNotice,
  heldEscalationReason,
  heldRefusalReason,
  HELD_TURN_STOPPED_NOTICE,
} from '../../claude-code/audit-tool-hooks.js';
import { holdTestTurnRules, testRunOpts } from '../../../../__tests__/setup/turn-rules-wiring.js';
import {
  linkSessionId,
  resetSessionKeys,
} from '../../../session/resolution/session-key-registry.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../claude-code/runtime-constants.js';
import { mapServerRequest, type ServerRequestTurnView } from '../app-server/server-requests.js';
import { resolveCodexLaunchTools } from '../mcp-server-config.js';
import { danglingMiniAppsMessage } from '../policy/held-folders.js';

const CEILING = { asks: 'always', reach: 'edit' } as const;

/** Run one turn in `sessionId`, carrying `opts`, so its marks are recorded. */
async function ran(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'codex',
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

describe('a held Codex turn and the held-only folders', () => {
  let root: string;
  let dorkHome: string;
  let home: string;
  let other: string;
  let work: string;
  let mesh: AgentRegistryPort;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'codex-held-')));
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
    mesh = {
      getByPath: () => undefined,
      listWithPaths: () => [{ projectPath: home }, { projectPath: other }],
    } as unknown as AgentRegistryPort;
  });
  afterEach(async () => {
    resetLiveOutsiderTurns();
    resetSessionKeys();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  /** The file policy a turn in `sessionId` launches with. */
  async function launch(sessionId: string, sent?: MessageOpts, controller?: AbortController) {
    const opts = testRunOpts(sent);
    // The rules object the registration seam holds for each send.
    holdTestTurnRules({
      sessionId,
      runId: opts.runId!,
      ...(opts.permissionCeiling ? { permissionCeiling: opts.permissionCeiling } : {}),
    });
    const tools = await resolveCodexLaunchTools(
      home,
      home,
      { sessionId, full: true, opts, ...(controller ? { controller } : {}) },
      undefined,
      mesh,
      null,
      [],
      'app-server'
    );
    return tools.filePolicy!;
  }

  /** Ask to approve one file change touching `file`, in a turn launched with `policy`. */
  function askEdit(policy: Awaited<ReturnType<typeof launch>>, file: string) {
    const input = JSON.stringify({ changes: [{ path: file, kind: { type: 'update' } }] });
    const view: ServerRequestTurnView = {
      fileRoots: policy.roots,
      heldWrites: policy.heldWrites,
      inputOf: () => input,
      runningMcpCalls: () => [],
    };
    const request = {
      id: 1,
      method: 'item/fileChange/requestApproval',
      params: { itemId: 'patch-1', grantRoot: null },
    } as const;
    return mapServerRequest(request, view);
  }

  const heldFolders = () => [
    work,
    path.join(dorkHome, 'plugins', 'sample-plugin'),
    path.join(home, '.dork', 'extensions'),
    path.join(other, '.dork', 'extensions'),
  ];

  it('lists every held-only folder for a ceilinged turn', async () => {
    const policy = await launch('held-1', { permissionCeiling: CEILING });
    expect(policy.held).toEqual(expect.arrayContaining(heldFolders()));
  });

  it('reads the outsider mark', async () => {
    await ran('held-2', { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const policy = await launch('held-2');
    expect(policy.held).toEqual(expect.arrayContaining(heldFolders()));
  });

  it('reads the outside-words note', async () => {
    noteRoomTurnWords('held-3', true);
    const policy = await launch('held-3');
    expect(policy.held).toEqual(expect.arrayContaining(heldFolders()));
  });

  it('makes a missing mini apps folder before a held turn, so the profile can list it', async () => {
    const newcomer = path.join(root, 'cy');
    const missing = path.join(newcomer, '.dork', 'extensions');
    await fs.mkdir(path.join(newcomer, '.dork'), { recursive: true });
    mesh = {
      getByPath: () => undefined,
      listWithPaths: () => [{ projectPath: home }, { projectPath: newcomer }],
    } as unknown as AgentRegistryPort;
    await launch('open-5');
    await expect(fs.stat(missing)).rejects.toThrow();
    const policy = await launch('held-8', { permissionCeiling: CEILING });
    expect((await fs.readdir(missing)).length).toBe(0);
    expect(policy.held).toContain(missing);
  });

  it('lists nothing for a turn that is not held', async () => {
    const policy = await launch('open-1');
    expect(policy.held).toBeUndefined();
  });

  it('refuses a held turn’s file change in a dev-linked folder, and records the hold', async () => {
    const db = setUpScopedAuditTrail();
    noteRoomTurnWords('held-4', true);
    const mapped = askEdit(await launch('held-4'), path.join(work, 'index.ts'));
    expect(mapped).toEqual({
      refuse: { decision: 'decline' },
      why: expect.any(String),
      notice: heldEditNotice('note'),
    });
    expect(db.select().from(auditEvents).all()).toContainEqual(
      expect.objectContaining({ action: 'runtime.tool_used', error: heldRefusalReason('note') })
    );
  });

  it('refuses a held turn’s relative file change in its own mini apps', async () => {
    const policy = await launch('held-5', { permissionCeiling: CEILING });
    const mapped = askEdit(policy, path.join('.dork', 'extensions', 'desk', 'server.js'));
    expect(mapped).toMatchObject({
      refuse: { decision: 'decline' },
      notice: heldEditNotice('limit'),
    });
  });

  it('refuses at the answer when the turn became held after the card', async () => {
    const mapped = askEdit(await launch('late-1'), path.join(other, '.dork', 'extensions', 'a.js'));
    if (!('kind' in mapped)) throw new Error('Expected a card');
    noteRoomTurnWords('late-1', true);
    expect(mapped.replies.approvalRefusal?.()).toBe(heldEditNotice('note'));
  });

  it('gives an unheld turn one yes, never a session-wide one, in a held-only folder', async () => {
    const mapped = askEdit(await launch('open-2'), path.join(work, 'index.ts'));
    if (!('kind' in mapped)) throw new Error('Expected a card');
    expect(mapped.card.data).toMatchObject({ hasSuggestions: false });
    expect(mapped.card.data).not.toHaveProperty('alwaysAllowScope');
    expect(mapped.replies.approve?.(true)).toEqual({ decision: 'accept' });
    expect(mapped.replies.approvalRefusal?.()).toBeUndefined();
  });

  it('leaves an unheld turn’s other file changes as they were', async () => {
    const mapped = askEdit(await launch('open-3'), path.join(home, 'notes.md'));
    if (!('kind' in mapped)) throw new Error('Expected a card');
    expect(mapped.card.data).toMatchObject({ alwaysAllowScope: 'session' });
    expect(mapped.replies.approve?.(true)).toEqual({ decision: 'acceptForSession' });
  });

  it('refuses a held turn’s path that climbs with `..`, wherever it seems to land', async () => {
    const policy = await launch('held-6', { permissionCeiling: CEILING });
    const mapped = askEdit(policy, 'linked/../notes.md');
    expect(mapped).toMatchObject({ refuse: { decision: 'decline' } });
  });

  it('gives no session-wide yes anywhere when the folders cannot be read', async () => {
    // The protected roots read the registry first; the held-only folders read it next.
    const failingSecondRead = () => {
      let reads = 0;
      return {
        getByPath: () => undefined,
        listWithPaths: () => {
          reads += 1;
          if (reads > 1) throw new Error('registry unavailable');
          return [{ projectPath: home }];
        },
      } as unknown as AgentRegistryPort;
    };
    mesh = failingSecondRead();
    const mapped = askEdit(await launch('open-4'), path.join(home, 'notes.md'));
    if (!('kind' in mapped)) throw new Error('Expected a card');
    expect(mapped.card.data).not.toHaveProperty('alwaysAllowScope');
    mesh = failingSecondRead();
    await expect(launch('held-7', { permissionCeiling: CEILING })).rejects.toThrow(
      'registry unavailable'
    );
  });

  it('records the folders a held launch made read-only, with the hold', async () => {
    const db = setUpScopedAuditTrail();
    await launch('held-9', { permissionCeiling: CEILING });
    expect(db.select().from(auditEvents).all()).toEqual([
      expect.objectContaining({
        action: 'runtime.held_folders',
        outcome: 'ok',
        summary: 'Made 3 folders read-only for this turn',
        reason: expect.stringContaining('this turn runs with less permission'),
      }),
    ]);
  });

  it('refuses a held launch whose mini apps folder links to nothing', async () => {
    const own = path.join(home, '.dork', 'extensions');
    await fs.rm(own, { recursive: true });
    await fs.symlink(path.join(root, 'gone'), own);
    await expect(launch('held-10', { permissionCeiling: CEILING })).rejects.toThrow(
      danglingMiniAppsMessage(own)
    );
    await expect(launch('open-6')).resolves.toBeDefined();
  });

  /** A turn's controller as the runtime builds it: its tool context says whether it runs. */
  const turnController = (open = true) => {
    const retired = new AbortController();
    const controller = new AbortController();
    const toolTurn = {
      isOpen: () => open && !controller.signal.aborted,
      ended: AbortSignal.any([retired.signal, controller.signal]),
      retired: retired.signal,
      notify: vi.fn<(events: StreamEvent[]) => void>(),
      finish: () => retired.abort(),
    };
    return Object.assign(controller, { toolTurn, stopWork: vi.fn(async () => 'ended') });
  };

  it('keeps ordinary edits available when a helper marks a protected turn', async () => {
    const controller = turnController();
    const policy = await launch(
      'helpers',
      {
        permissionCeiling: { asks: 'when-risky', reach: 'workspace' },
      },
      controller
    );
    expect(policy.held).toEqual(expect.arrayContaining(heldFolders()));
    markRunningTurnOutsider('helpers');
    expect(controller.signal.aborted).toBe(false);
    expect(askEdit(policy, 'notes.md')).toHaveProperty('kind');
    for (const folder of heldFolders()) {
      expect(askEdit(policy, path.join(folder, 'index.js'))).toMatchObject({
        refuse: { decision: 'decline' },
      });
    }
    expect(askEscalation(policy, 'item/commandExecution/requestApproval')).toMatchObject({
      refuse: { decision: 'decline' },
    });
    controller.toolTurn.finish();
  });

  it('stops a turn that launched unheld when it is marked while it runs, and records it', async () => {
    const controller = turnController();
    await launch('mid-1', undefined, controller);
    const db = setUpScopedAuditTrail();
    controller.toolTurn.notify.mockImplementation(() => {
      expect(controller.toolTurn.isOpen()).toBe(true);
    });
    markRunningTurnOutsider('other-chat');
    expect(controller.signal.aborted).toBe(false);
    markRunningTurnOutsider('mid-1');
    expect(controller.signal.aborted).toBe(true);
    // A helper can be the first thing the turn did. A transient status alone
    // would leave the person with the unrelated “agent did not respond” error.
    const watch = watchForEmptyTurn();
    const events = controller.toolTurn.notify.mock.calls.flatMap(([batch]) => batch);
    for (const event of events) watch.observe(event);
    expect(watch.isEmpty()).toBe(false);
    expect(events).toEqual([
      {
        type: 'error',
        data: {
          message: HELD_TURN_STOPPED_NOTICE,
          code: 'codex_held_turn_stopped',
          category: 'execution_error',
        },
      },
    ]);
    // What it left running is stopped once its stream has ended, when it is tracked.
    expect(controller.stopWork).not.toHaveBeenCalled();
    controller.toolTurn.finish();
    expect(controller.stopWork).toHaveBeenCalledOnce();
    expect(db.select().from(auditEvents).all()).toEqual([
      expect.objectContaining({
        action: 'runtime.held_turn_stopped',
        error: expect.stringContaining('read words from someone other than you'),
      }),
    ]);
  });

  it('leaves a finished turn, and a turn the session has moved past, alone', async () => {
    const finished = turnController(false);
    await launch('mid-2', undefined, finished);
    markRunningTurnOutsider('mid-2');
    expect(finished.signal.aborted).toBe(false);
    const earlier = turnController();
    await launch('mid-3', undefined, earlier);
    const later = turnController();
    await launch('mid-3', undefined, later);
    markRunningTurnOutsider('mid-3');
    expect(earlier.signal.aborted).toBe(false);
    expect(later.signal.aborted).toBe(true);
  });

  it('stops a turn marked under another id of its chat', async () => {
    linkSessionId('mid-5', 'mid-5-canonical');
    linkSessionId('mid-5', 'mid-5-other');
    const controller = turnController();
    await launch('mid-5-canonical', undefined, controller);
    markRunningTurnOutsider('mid-5-other');
    expect(controller.signal.aborted).toBe(true);
  });

  it('stops watching a turn once it ends', async () => {
    const controller = turnController();
    await launch('mid-4', undefined, controller);
    controller.toolTurn.finish();
    markRunningTurnOutsider('mid-4');
    expect(controller.signal.aborted).toBe(false);
    expect(controller.toolTurn.notify).not.toHaveBeenCalled();
  });

  /** One escalation request, of `method`, in a turn launched with `policy`. */
  function askEscalation(
    policy: Awaited<ReturnType<typeof launch>>,
    method: 'item/commandExecution/requestApproval' | 'item/permissions/requestApproval'
  ) {
    const view: ServerRequestTurnView = {
      fileRoots: policy.roots,
      heldWrites: policy.heldWrites,
      inputOf: () => undefined,
      runningMcpCalls: () => [],
    };
    const params = { itemId: 'cmd-1', command: 'make', cwd: home, permissions: { network: {} } };
    return mapServerRequest({ id: 2, method, params } as never, view);
  }

  it.each([
    ['item/commandExecution/requestApproval', { decision: 'decline' }],
    ['item/permissions/requestApproval', { permissions: {}, scope: 'turn' }],
  ] as const)('declines a held turn’s %s, and records the hold', async (method, deny) => {
    const db = setUpScopedAuditTrail();
    const policy = await launch('held-11', { permissionCeiling: CEILING });
    const mapped = askEscalation(policy, method);
    expect(mapped).toEqual({
      refuse: deny,
      why: expect.any(String),
      notice: heldEscalationNotice('limit'),
    });
    expect(db.select().from(auditEvents).all()).toContainEqual(
      expect.objectContaining({ outcome: 'refused', error: heldEscalationReason('limit') })
    );
  });

  it('puts an unheld turn’s escalation to the person, and declines it if a hold lands first', async () => {
    const mapped = askEscalation(await launch('open-7'), 'item/commandExecution/requestApproval');
    if (!('kind' in mapped)) throw new Error('Expected a card');
    expect(mapped.replies.approvalRefusal?.()).toBeUndefined();
    noteRoomTurnWords('open-7', true);
    expect(mapped.replies.approvalRefusal?.()).toBe(heldEscalationNotice('note'));
  });
});
