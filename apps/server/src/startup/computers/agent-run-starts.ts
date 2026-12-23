import { isDeepStrictEqual } from 'node:util';
import {
  agents,
  eq,
  extensionAgentSends,
  heartbeatBeats,
  sessionBirthAllocations,
  sessionStartedBy,
  type Db,
} from '@dorkos/db';
import { RunIdSchema, type TurnStartRequest } from '@dorkos/shared/turn-port';
import type { AgentRunBirth } from '../../services/core/runtime-seam/run-birth-source.js';
import { assertFreshSessionBirthKey } from '../../services/core/runtime-seam/session-birth-write.js';
import { serverRolePolicy } from '../compose/role-policy.js';
import { beatChatStartKey } from '../../services/heartbeats/beat-birth.js';
import {
  messageHoldsWords,
  messageOfRun,
} from '../../services/extensions/agent-send/agent-send-runs.js';
import { requestOf } from '../../services/runs/effects/handlers/start-turn.js';
import { StartPayloadSchema } from '../../services/runs/effects/start-payload.js';
import { getRunRecord } from '../../services/runs/index.js';

/** Only a personal computer owns both the reservation and first binding on this database. */
export function localBirthGuard() {
  return serverRolePolicy().isPersonalComputer ? assertFreshSessionBirthKey : undefined;
}

/**
 * Confirm the exact local start leased by this boot, including its admitted account and options.
 * Returns the run with the words the port read for it, which the request was admitted with.
 */
function currentStart(db: Pick<Db, 'select'>, request: TurnStartRequest) {
  const record = getRunRecord();
  if (!record || request.attempt !== 1 || request.tier !== 'owner') return;
  const run = record.store.get(request.runId, db);
  if (
    run?.origin?.kind !== request.origin.kind ||
    run.status !== 'queued' ||
    run.endedAt !== null ||
    !run.startKey
  )
    return;
  const start = record.effects.openStartOf(run.id);
  if (
    start?.state !== 'leased' ||
    start.leaseOwner !== record.store.epoch ||
    start.key !== `start:${run.id}:${run.attempt}`
  )
    return;
  const payload = StartPayloadSchema.safeParse(start.payload);
  const words = record.port.wordsOf(run);
  if (!payload.success || words === undefined) return;
  const admitted = requestOf(run, run.origin, words, payload.data, {
    go: true,
    ...(run.accountRef !== null ? { accountRef: run.accountRef } : {}),
  });
  return isDeepStrictEqual(admitted, request) ? { run, words } : undefined;
}

/** Prepare a local agent's reserved chat. Recheck the original owner at the first write. */
export function pendingAgentRunBirth(
  db: Db,
  request: TurnStartRequest,
  agentPath: string
): AgentRunBirth | undefined {
  const { sessionId, agentId, runtime } = request;
  if (!serverRolePolicy().isPersonalComputer || !agentId) return;
  const allocation = db
    .select()
    .from(sessionBirthAllocations)
    .where(eq(sessionBirthAllocations.sessionId, sessionId))
    .get();
  if (!allocation) return;
  const record = getRunRecord();
  const run = currentStart(db, request)?.run;
  if (!run?.startKey) return;
  const key = run.startKey;
  const source = allocation.internalSource;
  if (request.origin.kind === 'extension-message') {
    const messageId = messageOfRun(run);
    if (
      source?.kind !== 'server-mint' ||
      source.owner !== 'agent-send' ||
      request.cwd !== agentPath ||
      !messageId ||
      key !== run.sourceRef ||
      (RunIdSchema.safeParse(messageId).success && messageId !== run.id)
    )
      return;
    return {
      kind: 'agent-send',
      sessionId,
      agentPath,
      allocationCreatedAt: allocation.createdAt,
      sourceIsCurrent(tx) {
        assertFreshSessionBirthKey(tx, sessionId);
        const current = currentStart(tx, request);
        const message = tx
          .select()
          .from(extensionAgentSends)
          .where(eq(extensionAgentSends.id, messageId))
          .get();
        const starter = tx
          .select()
          .from(sessionStartedBy)
          .where(eq(sessionStartedBy.sessionId, sessionId))
          .get();
        const agent = tx.select().from(agents).where(eq(agents.id, agentId)).get();
        return (
          record === getRunRecord() &&
          current?.run.startKey === key &&
          current.run.sourceRef === key &&
          message?.agentId === agentId &&
          message.sessionId === sessionId &&
          message.status === 'queued' &&
          messageHoldsWords(message, current.words) &&
          message.createdAt === allocation.createdAt &&
          starter?.kind === 'extension' &&
          !starter.carried &&
          starter.startedBySessionId === null &&
          starter.extensionId === message.extensionId &&
          starter.originExtensionId === message.extensionId &&
          agent?.projectPath === agentPath
        );
      },
    };
  }
  if (
    request.origin.kind !== 'heartbeat' ||
    !request.unattended ||
    !runtime ||
    source?.kind !== 'heartbeat' ||
    run.sourceRef !== null
  )
    return;
  const beatId = key.split(':')[1];
  if (!beatId) return;
  return {
    kind: 'heartbeat',
    sessionId,
    agentPath,
    runtime,
    allocationCreatedAt: allocation.createdAt,
    sourceIsCurrent(tx, owner, date) {
      assertFreshSessionBirthKey(tx, sessionId);
      const current = currentStart(tx, request);
      const beat = tx.select().from(heartbeatBeats).where(eq(heartbeatBeats.id, beatId)).get();
      const agent = tx.select().from(agents).where(eq(agents.id, agentId)).get();
      return (
        record === getRunRecord() &&
        key === beatChatStartKey(beatId, date, sessionId) &&
        current?.run.startKey === key &&
        current.run.sourceRef === null &&
        owner === agentId &&
        beat?.agentId === agentId &&
        beat.turnSessionId === sessionId &&
        beat.endedAt === null &&
        agent?.projectPath === agentPath &&
        agent.runtime === runtime
      );
    },
  };
}
