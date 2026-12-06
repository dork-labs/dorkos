/**
 * The production failed-seat witness the room seat mover is handed as its
 * `recoveryCandidate`: the producer's record plus the durable failed room-turn
 * evidence, never a preference fallback.
 *
 * A composition root: it reads the chat's last turn, its transcript, its live
 * state and its account from turn code, so the rooms domain imports none of it
 * (DOR-5628).
 *
 * @module startup/accounts/room-failed-seat-candidate
 */
import { resolve } from 'node:path';
import { projectOfFolder } from '../../services/core/usage/account-eligibility.js';
import { resolveLaunchAccountRoot } from '../../services/runtimes/claude-code/claude-config-dir.js';
import { readFile, stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import {
  getSessionEventStore,
  peekProjector,
} from '../../services/session/session-state-projector.js';
import { latestClaudeRoomServerFailure } from '../../services/session/history/latest-room-failure.js';
import { claudeTranscriptPath } from '../../services/runtimes/claude-code/sessions/project-slug.js';
import { isTurnInFlight } from '../../services/session/message-dispatcher/turn-probes.js';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import { getAccountUsageStore } from '../../services/core/usage/current-usage-store.js';
import { mayAutoPickClaudeFolder } from '../../services/core/usage/account-ranking.js';
import type { RecoveryAuthority } from '../../services/rooms/reseat/required-launch-store.js';
import { failedSeatLedger } from '../../services/rooms/reseat/failed-seat-record.js';
import type { Seat } from '../../services/rooms/reseat/seat-mover.js';
import type { FailedSeatCandidate } from '../../services/rooms/reseat/seat-replacement.js';

interface ClaudeFailureReader {
  readFailedSeatAuthority(
    sessionId: string
  ): (RecoveryAuthority & { dispatchId: string; entryId: string; restored?: true }) | null;
}

/** Resolve only a proven Claude candidate with an intact transcript and current guards. */
export async function failedSeatCandidate(seat: Seat): Promise<FailedSeatCandidate | null> {
  if (!seat.sessionId) return null;
  const sessionId = seat.sessionId;
  if ((await runtimeRegistry.getSessionAgentPath(sessionId)) !== seat.agentPath) return null;
  const runtime = await runtimeRegistry.resolveForSession(sessionId);
  if (runtime.type !== 'claude-code' || !('readFailedSeatAuthority' in runtime)) return null;
  const reader = runtime as typeof runtime & ClaudeFailureReader;
  const authority = reader.readFailedSeatAuthority(sessionId);
  const events = getSessionEventStore();
  const witness = latestClaudeRoomServerFailure(
    events?.readLatestTurnStrict(sessionId) ?? null,
    seat.roomId
  );
  if (
    !authority ||
    !authority.accountId ||
    !witness ||
    witness.dispatchId !== authority.dispatchId ||
    witness.entryId !== authority.entryId
  )
    return null;
  const launchCwd = runtime.getSessionCwd?.(sessionId) ?? seat.agentPath;
  let project: Awaited<ReturnType<typeof projectOfFolder>>;
  try {
    project = await projectOfFolder(launchCwd);
  } catch {
    return null;
  }
  const transcript = claudeTranscriptPath(authority.root, launchCwd, sessionId);
  if (!transcript) return null;
  let signature: { mtimeMs: number; size: number };
  try {
    const before = await stat(transcript);
    const text = await readFile(transcript, 'utf8');
    const lines = text.split('\n').filter((line) => line.trim());
    if (
      lines.length === 0 ||
      lines.some((line) => {
        try {
          const record: unknown = JSON.parse(line);
          return !record || typeof record !== 'object';
        } catch {
          return true;
        }
      })
    )
      return null;
    const after = await stat(transcript);
    if (before.mtimeMs !== after.mtimeMs || before.size !== after.size) return null;
    signature = { mtimeMs: after.mtimeMs, size: after.size };
  } catch {
    return null;
  }
  const currentAllowed = () => {
    try {
      const now = reader.readFailedSeatAuthority(sessionId);
      const pause = agentPause();
      const projector = peekProjector(sessionId);
      const usage = getAccountUsageStore()?.peekByRoot('claude-code', authority.root);
      const disk = statSync(transcript);
      // Display attribution can fall back to `default`; that is not recovery authority.
      // An explicit current account must still name the exact previously observed root.
      const account = resolveLaunchAccountRoot({ hintId: authority.accountId!, project });
      return (
        (runtime.getSessionCwd?.(sessionId) ?? seat.agentPath) === launchCwd &&
        account.ok &&
        resolve(account.root) === authority.root &&
        now?.dispatchId === authority.dispatchId &&
        now.root === authority.root &&
        now.billing === authority.billing &&
        now.inference === authority.inference &&
        now.accountId === authority.accountId &&
        now.restored === authority.restored &&
        // A restored authority stands only inside the attempt that spent its record (DOR-4626).
        (authority.restored !== true || failedSeatLedger()?.holdsClaim(sessionId) === true) &&
        pause !== undefined &&
        !pause.isPaused(seat.agentPath) &&
        // A later process holds no projector for a chat it never ran; nothing can wait on a
        // person there. Live memory must still name one (DOR-4626).
        (projector === undefined
          ? authority.restored === true
          : !projector.hasPendingInteractions()) &&
        !isTurnInFlight(sessionId, runtime) &&
        !runtime.holdsBackgroundWork?.(sessionId) &&
        !runtime.isHelperWorking?.(sessionId) &&
        usage !== undefined &&
        usage.state === 'ok' &&
        mayAutoPickClaudeFolder(authority.root) &&
        disk.mtimeMs === signature.mtimeMs &&
        disk.size === signature.size
      );
    } catch {
      return false;
    }
  };
  return currentAllowed()
    ? {
        startSeq: witness.startSeq,
        endSeq: witness.endSeq,
        sourceDispatchId: witness.dispatchId,
        authority,
        currentAllowed,
      }
    : null;
}
