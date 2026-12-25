/**
 * The world the spin-off mark tests share: one agent, turns through the real level seam, a launcher
 * marked by a real read, a test database, and the rows the mark record writes. Nothing of ours is
 * mocked.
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
  clearTestHomes,
  registerTestHomes,
} from '../../../../core/agent-identity/__tests__/agent-home-fixture.js';
import { startServices } from '../../../../../startup/agent-tool-reach/session-start.js';

/** The startup's own services, as `session_start` reads them. */
export { startServices };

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

/** Every `turn.marked` row written since the last reset. */
const rows: TurnMarkedRow[] = [];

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

/** The database a test runs over. */
export interface ClearWorld {
  db: Db;
}

/** Forget every record the tests write to. */
function resetRecords(): void {
  rows.length = 0;
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetClearedSpinOffs();
  resetMarkRecord();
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
  const db = createTestDb();
  // How each chat started, on its row in the same database, as startup wires it.
  worldDb = db;
  setClearedStartRecord(spinOffStartRecord(db));
  return { db };
}

/** Take the world down. */
export function tearDown(): void {
  setClearedStartRecord(undefined);
  worldDb = undefined;
  setTurnMarkedSink(undefined);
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
