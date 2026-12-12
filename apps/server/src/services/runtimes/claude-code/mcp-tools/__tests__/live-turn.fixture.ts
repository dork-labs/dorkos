/**
 * A turn running now, for tests that call a registered agent's in-session DorkOS
 * tools: since C11-3 such a call goes through the tools port, which answers only
 * a call on its chat's live run, so a test calls inside one.
 */
import { eq, turnRuns } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { installRunRecord, uninstallRunRecord } from '../../../../runs/index.js';
import { forgetLiveRuns, holdLiveRun } from '../../../../session/turn-port/live-runs.js';

/** A registered agent's mesh id, in the form the tools port takes. */
export const ALPHA = '01HZY8X3K7Q4M2N6P9R5T1V0WA';

const EPOCH = '01BOOTEPOCH000000000000000';
const ONE_HOUR_MS = 3_600_000;
const ended: (() => void)[] = [];
let chats = 0;

/**
 * A chat with a turn of `agentId` running now, as a dispatched turn holds one.
 *
 * @param agentId - The registered agent the turn runs as.
 * @returns The session fields that put a server's calls in that chat.
 */
export function liveTurnOf(agentId: string): { sdkSessionId: string } {
  const chat = `chat-live-turn-${++chats}`;
  const db = createTestDb();
  const store = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status: 'running', agentId, ownerEpoch: EPOCH, leaseUntil: Date.now() + ONE_HOUR_MS })
    .where(eq(turnRuns.id, run.id))
    .run();
  const letGo = holdLiveRun(chat, run.id);
  ended.push(() => {
    letGo();
    forgetLiveRuns();
    uninstallRunRecord();
  });
  return { sdkSessionId: chat };
}

/** End every turn {@link liveTurnOf} started. Call it after each test. */
export function endLiveTurns(): void {
  for (const end of ended.splice(0)) end();
}
