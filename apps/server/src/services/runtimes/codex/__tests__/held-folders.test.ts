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
import { auditEvents } from '@dorkos/db';
import type { AgentRegistryPort, AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import { DEV_LINKS_FILE } from '@dorkos/shared/marketplace-schemas';
import { setUpScopedAuditTrail } from '../../../record/audit/__tests__/tool-use-harness.js';
import { initConfigManager } from '../../../core/config-manager.js';
import { recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../../core/turn-power/live-outsider-turns.js';
import { noteRoomTurnWords } from '../../../core/turn-power/outside-words.js';
import { heldEditNotice, heldRefusalReason } from '../../claude-code/audit-tool-hooks.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../claude-code/runtime-constants.js';
import { mapServerRequest, type ServerRequestTurnView } from '../app-server/server-requests.js';
import { resolveCodexLaunchTools } from '../mcp-server-config.js';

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
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  /** The file policy a turn in `sessionId` launches with. */
  async function launch(sessionId: string, opts?: MessageOpts) {
    const tools = await resolveCodexLaunchTools(
      home,
      home,
      { sessionId, full: true, ...(opts ? { opts } : {}) },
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
    expect(db.select().from(auditEvents).all()).toEqual([
      expect.objectContaining({ outcome: 'refused', error: heldRefusalReason('note') }),
    ]);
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
});
