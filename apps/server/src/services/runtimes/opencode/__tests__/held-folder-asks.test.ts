/**
 * A held OpenCode turn may not change a folder whose code runs with no click (DOR-5023): every
 * dev-linked folder and every mini apps folder, by `edit` or by `bash`, in every mode. Claude Code
 * refuses that through its hooks; OpenCode's asks all reach DorkOS, so it is refused there, and
 * each refusal is recorded in Activity with the hold that applied. A turn that isn't held is
 * unchanged.
 *
 * @vitest-environment node
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import { DEV_LINKS_FILE } from '@dorkos/shared/marketplace-schemas';
import {
  setUpScopedAuditTrail,
  toolRows,
} from '../../../record/audit/__tests__/tool-use-harness.js';
import { recordRuntimeToolCall } from '../../../runtimes/shared/tools/record-tool-use.js';
import { toolActorOf } from '../../../record/audit/tool-call-row.js';
import { initConfigManager } from '../../../core/config-manager.js';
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
import { holdTestTurnRules, testRunOpts } from '../../../../__tests__/setup/turn-rules-wiring.js';
import { enforceApprovals, PendingApprovalStore } from '../messaging/approvals.js';
import type { ApprovalRouting } from '../messaging/approvals.js';
import { OpenCodeSessionRegistry } from '../sessions/session-registry.js';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';

const CEILING = { asks: 'always', reach: 'edit' } as const;

/** The guard's check in this process, through the wire's filter, as the child answers. */
const shellCheck: ShellChecker = async (command, where, reads) => {
  const answer = await checkShellCall(command, where, reads);
  return { outcome: 'checked', ...answerFrom({ type: 'answer', id: 1, answer }, 1)! };
};

/** Run one turn in `sessionId`, carrying `opts`, so its marks are recorded. */
async function ran(sessionId: string, opts?: MessageOpts) {
  const runtime = recordTurnLevels(
    {
      type: 'opencode',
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

async function collect(stream: AsyncIterable<StreamEvent>) {
  const result: StreamEvent[] = [];
  for await (const item of stream) result.push(item);
  return result;
}

describe('a held OpenCode turn and the held-only folders', () => {
  let root: string;
  let dorkHome: string;
  let home: string;
  let other: string;
  let work: string;
  let respond: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'oc-held-')));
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
    respond = vi.fn().mockResolvedValue({ data: true });
  });
  afterEach(async () => {
    resetLiveOutsiderTurns();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  /** One ask from the turn `sessionId`, at `mode`, held by `ceiling` when given. */
  async function ask(
    sessionId: string,
    mode: string,
    tool: 'edit' | 'bash',
    input: Record<string, unknown>,
    ceiling?: typeof CEILING,
    helperId?: string
  ) {
    const runId = testRunOpts().runId!;
    holdTestTurnRules({ sessionId, runId, ...(ceiling ? { permissionCeiling: ceiling } : {}) });
    const turn: ApprovalRouting = {
      runId,
      sessionId,
      ocSessionId: `oc-${sessionId}`,
      cwd: home,
      directory: home,
      permissions: {
        pendingPermissionSessions: new Map(helperId ? [[`ask-${sessionId}`, helperId]] : []),
        permissionCallIds: new Map([[`ask-${sessionId}`, `call-${sessionId}`]]),
      },
      protectedRoots: {
        cwd: home,
        data: dorkHome,
        home: root,
        accounts: [],
        agentFolders: [home],
        agentHomes: [home, other],
      },
      ...(ceiling ? { permissionCeiling: ceiling } : {}),
    };
    const registry = new OpenCodeSessionRegistry();
    registry.register(sessionId, { permissionMode: mode });
    const provider = {
      getClient: async () => ({ postSessionIdPermissionsPermissionId: respond }),
    } as unknown as OpenCodeClientProvider;
    return collect(
      enforceApprovals(
        { provider, registry, approvals: new PendingApprovalStore(), shellCheck },
        turn,
        {
          type: 'approval_required',
          data: {
            toolCallId: `ask-${sessionId}`,
            toolName: tool,
            input: JSON.stringify(input),
            timeoutMs: 1,
            startedAt: 1,
            hasSuggestions: false,
          },
        }
      )
    );
  }

  /** The refusal the person sees for one held ask. */
  const refusal = (reason: string) => [
    expect.objectContaining({
      type: 'permission_denied',
      data: expect.objectContaining({ reasonType: 'held_folder', reason }),
    }),
  ];

  it.each([undefined, 'ses_child'])(
    'records one held edit refusal even after the native error (helper %s)',
    async (helperId) => {
      const db = setUpScopedAuditTrail();
      const events = await ask(
        'held-1',
        'default',
        'edit',
        { filepath: path.join(work, 'index.ts') },
        CEILING,
        helperId
      );
      expect(events).toEqual(refusal(devLinkReadOnlyMessage()));
      // The stream then reports the call ended with an error: it is still recorded once.
      recordRuntimeToolCall(
        {
          runtime: 'opencode',
          sessionId: 'held-1',
          toolCallId: 'call-held-1',
          ...(helperId ? { helperId } : {}),
          name: 'edit',
          input: '{}',
          actor: toolActorOf('opencode', { cwd: home })!,
        },
        'failed'
      );
      expect(toolRows(db)).toMatchObject([
        {
          source: { toolCallId: 'call-held-1' },
          links: helperId ? { causedBy: `helper:${helperId}` } : null,
        },
      ]);
      expect(db.select().from(auditEvents).all()).toEqual([
        expect.objectContaining({
          outcome: 'refused',
          error: heldRefusalReason('limit'),
          targetName: 'index.ts',
        }),
      ]);
    }
  );

  it('refuses a marked turn’s edit into its own mini apps at Full', async () => {
    await ran('held-2', { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const events = await ask('held-2', 'bypassPermissions', 'edit', {
      filepath: path.join(home, '.dork', 'extensions', 'desk', 'server.js'),
    });
    expect(events).toEqual(refusal(ownExtensionsReadOnlyMessage()));
  });

  it('refuses a note-only turn’s relative edit into another agent’s mini apps', async () => {
    noteRoomTurnWords('held-3', true);
    const events = await ask('held-3', 'bypassPermissions', 'edit', {
      files: [
        { filePath: path.relative(home, path.join(other, '.dork', 'extensions', 'board', 'a.js')) },
      ],
    });
    expect(events).toEqual(refusal(SHELL_WRITE_DENY_REASON));
  });

  it('refuses a marked turn’s shell write into a dev-linked folder at Full', async () => {
    await ran('held-4', { permissionCeiling: CARRIED_OUTSIDER_LEVEL });
    const db = setUpScopedAuditTrail();
    const events = await ask('held-4', 'bypassPermissions', 'bash', {
      command: `echo x > ${path.join(work, 'index.ts')}`,
      dorkosWorkdir: null,
    });
    expect(events).toEqual(refusal(devLinkReadOnlyMessage()));
    expect(db.select().from(auditEvents).all()).toEqual([
      expect.objectContaining({ outcome: 'refused', error: heldRefusalReason('mark') }),
    ]);
  });

  it('leaves a turn that is not held alone', async () => {
    const events = await ask('open-1', 'bypassPermissions', 'edit', {
      filepath: path.join(work, 'index.ts'),
    });
    expect(events).toEqual([]);
    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ body: { response: 'once' } }));
  });
});
