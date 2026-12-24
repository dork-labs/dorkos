/**
 * The world the spin-off clearing tests share: one agent, turns through the real level seam, a
 * launcher marked by a real read, the real approval service over a test database, and the rows the
 * mark record writes. Nothing of ours is mocked.
 *
 * @module services/conversations/chat-messages/spin-off/__tests__/spin-off-clearing.fixture
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { sessionMetadata, type Db } from '@dorkos/db';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { ApprovalService } from '../../../../core/approvals/index.js';
import { familyInputHash } from '../../../../core/approvals/approval-retirement.js';
import { resolveCallPermission } from '../../../../core/capabilities/permission-enforcement.js';
import { resetChosenTurns } from '../../../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { resetCarriedSources } from '../../../../core/turn-power/carried-sources.js';
import {
  resetClearedSpinOffs,
  setClearedStartRecord,
} from '../../../../core/turn-power/chat-outside-words.js';
import { spinOffStartRecord } from '../../../../core/runtime-seam/spin-off-start.js';
import {
  markRunningTurnOutsider,
  recordTurnLevels,
} from '../../../../core/turn-power/turn-levels.js';
import {
  resetMarkRecord,
  setTurnMarkedSink,
  type TurnMarkedRow,
} from '../../../../core/turn-power/mark-record/mark-record.js';
import {
  resetMarkOutcomes,
  setMarkOutcomeSink,
  type MarkOutcomeRow,
} from '../../../../core/turn-power/mark-record/mark-outcomes.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { startServices } from '../../../../../startup/agent-tool-reach/session-start.js';

/** The startup's own services, which the clearing reads through as `session_start` does. */
export { startServices };
import { outsiderStartCeiling } from '../facts.js';
import {
  describeSpinOffClearCapability,
  setSpinOffClearApprovals,
  type SpinOffBinding,
} from '../spin-off-clearing.js';

/** The one agent: the launcher and every spin-off run as it. */
export const ANA = {
  agentPath: '/agents/ana',
  displayName: 'Ana',
  createdAt: '2026-11-19T12:00:00Z',
};

/** Where the launcher read from: a page on a host no one trusts. */
export const PAGE_HOST = 'news.example.com';

/** What the launcher read: a page no one trusts. */
export const PAGE: ReadMarkSource = { kind: 'web', host: PAGE_HOST };

let counter = 0;

/** A fresh id for one test. */
export const fresh = (what: string) => `spin-off-clear-${what}-${(counter += 1)}`;

/** Every `turn.marked` row and mark-outcome row written since the last reset. */
export const rows: TurnMarkedRow[] = [];
export const outcomes: MarkOutcomeRow[] = [];

/** One turn at Full autonomy through the real level seam. */
export async function turn(sessionId: string, opts?: MessageOpts): Promise<void> {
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

/** The world's database, while a test runs. */
let worldDb: Db | undefined;

/**
 * Give a chat the row its first turn's binding writes: a person's chat, else an agent's launch
 * with how it started.
 *
 * @param sessionId - The chat.
 * @param start - How an agent's launch started; omitted for a person's chat.
 */
export function boundRow(sessionId: string, start?: 'clean' | 'carried' | 'cleared'): void {
  worldDb!
    .insert(sessionMetadata)
    .values({
      sessionId,
      runtime: 'claude-code',
      launchOrigin: start ? 'agent-launch' : 'interactive',
      spinOffStart: start ?? null,
      createdAt: '2026-11-19T12:00:00Z',
    })
    .onConflictDoUpdate({
      target: sessionMetadata.sessionId,
      set: { runtime: 'claude-code', launchOrigin: start ? 'agent-launch' : 'interactive' },
    })
    .run();
}

/** A launcher chat whose turn read {@link PAGE}, so its launches carry its mark. */
export async function markedLauncher(): Promise<string> {
  const launcher = fresh('launcher');
  boundRow(launcher);
  await turn(launcher, { cwd: ANA.agentPath });
  markRunningTurnOutsider(launcher, ANA.agentPath, PAGE);
  return launcher;
}

/** The bound a `session_start` from `launcher` carries, as the handler reads it. */
export function boundFrom(launcher: string) {
  return outsiderStartCeiling(startServices, {
    agentPath: ANA.agentPath,
    chat: { sessionId: launcher },
  });
}

/** The calling chat, as `session_start` resolved it: a card the registry's gate did not raise. */
export function callerIn(launcher: string, over: Record<string, unknown> = {}) {
  return {
    agentPath: ANA.agentPath,
    label: 'Ana',
    chat: { sessionId: launcher },
    raisedCard: false,
    unattended: false,
    ...over,
  };
}

/** What a launch from `launcher` binds, with any field changed. */
export function bindingFor(launcher: string, over: Partial<SpinOffBinding> = {}): SpinOffBinding {
  return {
    launcher,
    agentPath: ANA.agentPath,
    brief: 'Draft the release notes from the issue list.',
    seed: 'The issue list is in the tracker.',
    cwd: '/agents/ana/work',
    account: null,
    model: null,
    mode: 'bypassPermissions',
    ...over,
  };
}

/** Whether a connected-app write from this chat raises a card. */
export async function writeCards(sessionId: string): Promise<boolean> {
  const answer = await resolveCallPermission({
    action: { id: 'connectors.execute_write', tier: 'act', area: null },
    identity: ANA,
    sessionId,
    sameSource: {
      connectionId: 'connection-c',
      toolkit: 'linear',
      classification: 'write',
      writesBackUnasked: false,
    },
  });
  return answer?.state === 'ask';
}

/** The approval service a test's cards are raised through, and its database. */
export interface ClearWorld {
  db: Db;
  approvals: ApprovalService;
}

/** Forget every record the tests write to. */
function resetRecords(): void {
  rows.length = 0;
  outcomes.length = 0;
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetClearedSpinOffs();
  resetMarkRecord();
  resetMarkOutcomes();
  resetChosenTurns();
}

/** A home folder of its own, so no person's own runtime files decide a test. */
let home: string | undefined;

/** Set the world up for one test; {@link tearDown} takes it down. */
export function setUp(): ClearWorld {
  resetRecords();
  home = mkdtempSync(path.join(tmpdir(), 'spin-off-clear-home-'));
  vi.stubEnv('HOME', home);
  registerTestHomes([ANA.agentPath]);
  setTurnMarkedSink((row) => {
    rows.push(row);
    return `row-${rows.length}`;
  });
  setMarkOutcomeSink((row) => void outcomes.push(row));
  const db = createTestDb();
  const approvals = new ApprovalService(db, { describeCapability: describeSpinOffClearCapability });
  setSpinOffClearApprovals(approvals, familyInputHash);
  // How each chat started, on its row in the same database, as startup wires it.
  worldDb = db;
  setClearedStartRecord(spinOffStartRecord(db));
  return { db, approvals };
}

/** Take the world down. */
export function tearDown(): void {
  setSpinOffClearApprovals(null);
  setClearedStartRecord(undefined);
  worldDb = undefined;
  setTurnMarkedSink(undefined);
  setMarkOutcomeSink(undefined);
  resetRecords();
  clearTestHomes();
  vi.unstubAllEnvs();
  if (home) rmSync(home, { recursive: true, force: true });
  home = undefined;
}

/** The start row a chat's first turn wrote. */
export function startRowOf(sessionId: string): TurnMarkedRow | undefined {
  return rows.find((row) => row.sessionId === sessionId && row.markSource.kind === 'start');
}
