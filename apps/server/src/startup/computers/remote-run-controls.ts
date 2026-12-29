/**
 * The stop and the answer of runs on other computers, composed for a home
 * (spec `space-computer-contract` §5.2, §5.6, §6.1; step W16).
 *
 * - **Routing.** A run's stop or answer goes to the face of the computer its
 *   owner names, found by the home's own record of that computer
 *   (`remote-run-face.ts` checks the owner and the current send around it).
 * - **The home's record of who.** Each stop and answer is written to the
 *   audit log with the actor of the request's own scope (`recordAudit`),
 *   naming the computer and the run; nothing the computer sends says who.
 * - **A stricter change the computer did not acknowledge** in 5 seconds stops
 *   the run (`turn.stop`, §5.6), as DorkOS's own stop.
 * - **The computer is back.** Each applied status lets the computer's face
 *   send what its stops, rules pushes and kept answers still owe it, and
 *   shows each new native card on Needs you (`native-card-approvals.ts`).
 *
 * @module startup/computers/remote-run-controls
 */
import type { TurnAnswer } from '@dorkos/shared/turn-answer';
import { logger } from '../../lib/logger.js';
import { forwardingRuntimes, homeComputers } from '../../services/core/hub-relay/index.js';
import type { ComputerFaces } from '../../services/core/hub-relay/remote-face/computer-faces.js';
import type { RemoteComputerFace } from '../../services/core/hub-relay/remote-face/remote-face.js';
import type { HomeRules } from '../../services/core/hub-relay/rules-copy/home-rules.js';
import { currentAuditActor } from '../../services/record/audit/audit-context.js';
import { auditTrail, recordAudit } from '../../services/record/audit/audit-trail.js';
import { getRunRecord } from '../../services/runs/index.js';
import {
  answerRemoteRun,
  installRemoteRunRouting,
  remoteRunLiveness,
  type RemoteRunControls,
} from '../../services/runs/remote-runs/remote-run-face.js';
import { installRunLiveness } from '../../services/runs/run-view.js';
import { NativeCardApprovals, nativeCardApprovalService } from './native-card-approvals.js';
import { remoteRunLeases } from '../../services/runs/remote-runs/remote-lease.js';

/** What the controls read of the home's computer records. */
interface ComputerRecords {
  /** The channel id of the computer a `dork:host:` reference names, or `null`. */
  channelOf(hostRef: string): string | null;
  /** The record id of the computer on a channel, or `null`. */
  hostOfChannel(computerId: string): string | null;
}

/** One audit row for a stop or an answer of a run on another computer. */
function recordControl(
  hostRef: string,
  runId: string,
  what: { action: string; summary: string; ok: boolean }
): void {
  recordAudit({
    action: what.action,
    operation: 'execute',
    outcome: what.ok ? 'ok' : 'failed',
    target: { type: 'run', id: runId, containerId: hostRef },
    summary: what.summary,
  });
}

/**
 * Tell the person an answer was not used: the computer restarted before it
 * arrived, so the ask it answered is gone (spec §5.2, "Answers"; D19). The
 * line is the audit row's, which the person reads in Activity.
 *
 * @param hostRef - The computer's record, as a `dork:host:` reference.
 * @param runId - The run the ask was under.
 */
export function recordUnusedAnswer(hostRef: string, runId: string): void {
  const system = auditTrail()?.accounts.system();
  recordAudit({
    ...(system ? { actor: system } : {}),
    action: 'hub.relay.turn.answer_unused',
    operation: 'execute',
    outcome: 'failed',
    target: { type: 'run', id: runId, containerId: hostRef },
    summary: 'The computer restarted, so this answer was not used.',
  });
}

/**
 * The one row a remote run's answer writes, whichever door it came through
 * (the chat or the Needs you card, W16): the person and the device of the
 * request that decided (its scope), the computer, the run, the ask and the
 * answer.
 */
function recordAnswer(
  hostRef: string,
  runId: string,
  askId: string,
  response: TurnAnswer,
  applied: boolean
): void {
  const scope = currentAuditActor();
  const answer = response.kind !== 'tool' ? response.kind : response.approved ? 'allow' : 'deny';
  recordAudit({
    source: { surface: scope?.surface ?? 'system', toolCallId: askId },
    action: 'hub.relay.turn.answer',
    operation: 'execute',
    outcome: applied ? 'ok' : 'failed',
    target: { type: 'run', id: runId, containerId: hostRef },
    change: [{ field: 'answer', after: answer }],
    summary: `${answer === 'allow' ? 'Allowed' : 'Answered'} a request from another computer${
      applied ? '' : ' (not applied)'
    }`,
  });
}

/**
 * One computer's face, with each stop and answer recorded on the home.
 *
 * @param face - The computer's remote face.
 * @param hostRef - Its record, as a `dork:host:` reference.
 * @param itemStopped - Keeps a stop of one background item, before it is sent. A caller that
 *   only stops whole runs leaves it out.
 */
export function recordedControls(
  face: RemoteComputerFace,
  hostRef: string,
  itemStopped?: (runId: string, backgroundWorkId: string) => void
): RemoteRunControls {
  return {
    async stop(runId, backgroundWorkId) {
      // Saved first: a home that restarts now must not sign a copy that names it again.
      if (backgroundWorkId !== undefined) itemStopped?.(runId, backgroundWorkId);
      const receipt = await face.stop(runId, backgroundWorkId);
      const ok = receipt.outcome === 'acked' || receipt.outcome === 'closed';
      recordControl(hostRef, runId, {
        action: 'hub.relay.turn.stop',
        summary:
          backgroundWorkId === undefined
            ? `Stopped a turn on another computer (${receipt.outcome})`
            : `Stopped a task on another computer (${receipt.outcome})`,
        ok,
      });
      return receipt;
    },
    async answer(runId: string, interactionId: string, response: TurnAnswer) {
      const applied = await face.answer(runId, interactionId, response);
      recordAnswer(hostRef, runId, interactionId, response, applied);
      return applied;
    },
    isLive: (runId, ownerBootId) => face.isLive(runId, ownerBootId),
  };
}

/**
 * Compose the stop and the answer of runs on other computers for this home.
 *
 * @param computers - The home's computer records.
 * @param faces - The home's computer faces.
 * @param rules - The home's rules copies.
 * @param itemStopped - Keeps a stop of one background item on its record.
 */
export function composeRemoteRunControls(
  computers: ComputerRecords,
  faces: Pick<ComputerFaces<unknown>, 'for' | 'statusApplied'>,
  rules: Pick<HomeRules, 'onUnacknowledged'>,
  itemStopped: (runId: string, backgroundWorkId: string) => void
): void {
  installRemoteRunRouting({
    leases: remoteRunLeases,
    controlsOf: (hostRef) => {
      const computerId = computers.channelOf(hostRef);
      const face = computerId === null ? null : faces.for(computerId);
      return face?.kind === 'remote' ? recordedControls(face.face, hostRef, itemStopped) : null;
    },
  });
  installRunLiveness(remoteRunLiveness);
  // A stricter change not acknowledged in time stops the run, as DorkOS's own stop (§5.6).
  rules.onUnacknowledged((put) => {
    if (!put.stricter) return;
    const system = auditTrail()?.accounts.system();
    const by = system ? (`dork:${system.kind}:${system.accountId}` as const) : undefined;
    void getRunRecord()
      ?.port.stop(put.runId, by)
      .catch((error: unknown) => {
        logger.warn('[SpaceComputers] could not stop a run its computer left unacknowledged', {
          error: (error as Error).name,
        });
      });
  });
  // Each native card shown on Needs you, answered there through the run's own routing (G12).
  const native = new NativeCardApprovals({
    approvals: nativeCardApprovalService,
    cards: forwardingRuntimes.nativeCards,
    answer: async (runId, askId, response) => {
      const record = getRunRecord();
      return !!(record && (await answerRemoteRun(record.store, runId, askId, response)));
    },
  });
  homeComputers.onReport((computerId) => {
    const hostId = computers.hostOfChannel(computerId);
    if (hostId !== null) native.reported(hostId);
    void faces.statusApplied(computerId).catch((error: unknown) => {
      logger.warn('[SpaceComputers] could not send what a computer was owed', {
        error: (error as Error).name,
      });
    });
  });
}
