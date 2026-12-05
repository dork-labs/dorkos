import { isDeepStrictEqual } from 'node:util';
import { eq, todoTurns, type Db } from '@dorkos/db';
import { WakeRequestSchema, wakeStartKey, type TurnStartRequest } from '@dorkos/shared/turn-port';
import { RUNS } from '../../../config/constants.js';
import type { RunRecord } from '../index.js';
import { continuationWords, RESTART_SOURCE } from '../recovery/continue-after-restart.js';
import type { TurnRun } from '../run-store.js';
import { requestOf } from './handlers/start-turn.js';
import { StartPayloadSchema, startPayloadOf } from './start-payload.js';
import { WAKE_SOURCE } from './wakes.js';

type Read = Pick<Db, 'select'>;

/** Recovery may continue a delivered turn. Its words always come from recovery. */
function firstRun(db: Read, record: RunRecord, run: TurnRun, request: TurnStartRequest) {
  if (run.attempt > RUNS.RESTART_CONTINUE_MAX + 1) return;
  let current = run;
  let words: string | undefined;
  while (current.attempt > 1) {
    const id = current.continuesRunId;
    if (
      !id ||
      current.openedBy !== 'recovery' ||
      current.attemptReason !== 'restart' ||
      current.startKey !== `continue:${id}` ||
      current.sourceRef !== `${RESTART_SOURCE}:${id}`
    )
      return;
    const dead = record.store.get(id, db);
    if (
      !dead ||
      (dead.status !== 'ended' && dead.status !== 'settled') ||
      (dead.ending !== 'process_died' && dead.ending !== 'shutdown') ||
      dead.endingDetail.restart !== 'continued' ||
      !dead.deliveredAt ||
      dead.endingDetail.delivery === 'unknown' ||
      dead.attempt !== current.attempt - 1 ||
      dead.chainId !== run.chainId ||
      dead.sessionId !== run.sessionId ||
      dead.agentId !== run.agentId ||
      dead.runtime !== request.runtime ||
      dead.askedByRef !== null ||
      !isDeepStrictEqual(dead.origin, run.origin)
    )
      return;
    words ??= continuationWords(dead.lostBackground);
    current = dead;
  }
  if (current.id !== run.chainId || current.attempt !== 1 || current.continuesRunId !== null)
    return;
  return { first: current, words };
}

/** Read only the locally admitted request, matched to its wake and the same to-do ledger row. */
export function currentTodoWake(
  db: Read,
  record: RunRecord | undefined,
  request: TurnStartRequest
) {
  if (!record || request.askedByRef || request.newDirectChat) return;
  const run = record.store.get(request.runId, db);
  if (
    run?.origin?.kind !== 'chat-message' ||
    run.status !== 'queued' ||
    run.endedAt !== null ||
    run.askedByRef !== null ||
    request.attempt !== run.attempt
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
  const chain = firstRun(db, record, run, request);
  if (!payload.success || !chain) return;
  const { first } = chain;
  const source = `${WAKE_SOURCE}:`;
  if (!first.sourceRef?.startsWith(source)) return;
  const effect = record.effects.get(first.sourceRef.slice(source.length));
  if (
    effect?.kind !== 'wake_chat' ||
    effect.state !== 'done' ||
    effect.key !== first.startKey ||
    !effect.outcome ||
    typeof effect.outcome !== 'object' ||
    !('runId' in effect.outcome) ||
    effect.outcome.runId !== first.id
  )
    return;
  // The wake keeps its key and outcome after recovery strips its original words.
  const key = wakeStartKey('todo', '');
  if (!effect.key.startsWith(key)) return;
  const eventId = effect.key.slice(key.length);
  let words = chain.words;
  if (words === undefined) {
    const parsed = WakeRequestSchema.safeParse(effect.payload);
    if (!parsed.success) return;
    const wake = parsed.data;
    if (
      wake.sourceKind !== 'todo' ||
      wake.eventId !== eventId ||
      wake.start.origin.kind !== 'chat-message' ||
      wake.start.askedByRef !== undefined ||
      wake.start.agentId !== run.agentId ||
      wake.start.sessionId !== run.sessionId ||
      !isDeepStrictEqual(startPayloadOf(wake.start), payload.data)
    )
      return;
    words = wake.start.content;
  } else if (
    !isDeepStrictEqual(effect.payload, {
      sourceKind: 'todo',
      eventId,
      sessionId: first.sessionId,
      origin: first.origin,
      wordsLetGo: true,
    })
  )
    return;
  const admitted = requestOf(run, run.origin, words, payload.data, {
    go: true,
    ...(run.accountRef !== null ? { accountRef: run.accountRef } : {}),
  });
  if (!isDeepStrictEqual(admitted, request)) return;
  const turn = db.select().from(todoTurns).where(eq(todoTurns.id, eventId)).get();
  if (
    turn?.status !== 'started' ||
    turn.sessionId !== run.sessionId ||
    turn.agentId !== run.agentId ||
    turn.startedAt !== turn.createdAt
  )
    return;
  return { turn, startId: start.id, attempt: start.attempts };
}
