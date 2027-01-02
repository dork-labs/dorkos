/**
 * What a `start_turn` effect keeps beside its run (spec `turns-survive-restarts`
 * §6.1): the caller's turn options that are not a record column, so the
 * handler can build the computer face's request after a restart. References,
 * settings and DorkOS copy only: the words stay where their caller keeps them
 * (`turn-port.ts`), and who the turn is for, what started it, where its words wait and
 * its deadline are the run's own columns. The one exception is a composer's
 * words that have no row yet, kept as `content` for a while (`composer-words.ts`,
 * §3.7): the schema reads past them and strips them, so no parse ever sees them.
 *
 * @module services/runs/effects/start-payload
 */
import { z } from 'zod';
import { and, eq, turnEffects, type Db } from '@dorkos/db';
import {
  RoomTurnSchema,
  StartTurnInputSchema,
  type StartTurnInput,
} from '@dorkos/shared/turn-port';
import { TurnCommandIntentSchema } from '@dorkos/shared/turn-command-intent';
import { RoomHoldSchema } from '../room-hold.js';

const fields = StartTurnInputSchema.shape;

/** The payload, parsed with the port's own field schemas; kept words are stripped. */
export const StartPayloadSchema = z
  .strictObject({
    cwd: fields.cwd,
    tier: fields.tier,
    originRef: fields.originRef,
    permissionCeiling: fields.permissionCeiling,
    systemPromptAppend: fields.systemPromptAppend,
    additionalDirectories: fields.additionalDirectories,
    prepare: fields.prepare,
    settings: fields.settings,
    seedContext: fields.seedContext,
    accountHint: fields.accountHint,
    runtime: fields.runtime,
    unattended: fields.unattended,
    carriedMarks: fields.carriedMarks,
    wordsFrom: fields.wordsFrom,
    task: fields.task,
    continuationHold: fields.continuationHold,
    continues: fields.continues,
    approvalVerdict: fields.approvalVerdict,
    relay: fields.relay,
    launcher: fields.launcher,
    newDirectChat: fields.newDirectChat,
    // A room turn's fields, saved without its context, which stays in this process (T10).
    room: RoomTurnSchema.omit({ context: true }).optional(),
    roomTrigger: RoomHoldSchema.optional(),
    endIfBusy: StartTurnInputSchema.shape.endIfBusy,
    chatBox: fields.chatBox,
    // A protected source's start (T11b): marked, and its claim's carry when handed over.
    protectedWords: fields.protectedWords,
    handoffCarry: fields.handoffCarry,
    // Which command intent the run is, never its instructions: those are
    // words, held in this process only (`turn-port.ts`), so a restart loses
    // them and the notice can say which start was lost (W9).
    commandIntent: TurnCommandIntentSchema.pick({ id: true }).optional(),
    content: fields.content.optional(),
  })
  .transform(({ content: _content, ...payload }) => payload);

/** A `start_turn` effect's payload. See {@link StartPayloadSchema}. */
export type StartPayload = z.output<typeof StartPayloadSchema>;

/**
 * The payload a start saves: every turn option the run's columns do not hold.
 *
 * @param start - The parsed start.
 */
export function startPayloadOf(start: StartTurnInput): StartPayload {
  const {
    sessionId: _sessionId,
    agentId: _agentId,
    content: _content,
    origin: _origin,
    sourceRef: _sourceRef,
    notAfter: _notAfter,
    startKey: _startKey,
    askedByRef: _askedByRef,
    // A page's events cross only on the hand-over request, never in a saved start (T11b).
    docEvents: _docEvents,
    commandIntent,
    room,
    ...rest
  } = start;
  const payload = commandIntent ? { ...rest, commandIntent: { id: commandIntent.id } } : rest;
  if (!room) return payload;
  const { context: _context, ...saved } = room;
  return { ...payload, room: saved };
}

/**
 * Who launched a run, from its saved start, whatever became of that start: a
 * message in its chat's queue still names who sent it.
 *
 * @param db - The machine store.
 * @param runId - The run.
 * @returns The launcher, or `undefined` for a start that names none.
 */
export function savedLauncherOf(db: Db, runId: string): StartPayload['launcher'] {
  const saved = db
    .select({ payload: turnEffects.payloadJson })
    .from(turnEffects)
    .where(and(eq(turnEffects.runId, runId), eq(turnEffects.kind, 'start_turn')))
    .get();
  if (!saved) return undefined;
  return z.object({ launcher: fields.launcher }).parse(JSON.parse(saved.payload) ?? {}).launcher;
}
