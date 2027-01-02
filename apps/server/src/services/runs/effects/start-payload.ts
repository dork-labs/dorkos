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
  personTyped,
  RoomTurnSchema,
  StartTurnInputSchema,
  type StartTurnInput,
} from '@dorkos/shared/turn-port';
import { TurnCommandIntentSchema } from '@dorkos/shared/turn-command-intent';
import { RoomHoldSchema } from '../room-hold.js';
import type { RunStore, TurnRun } from '../run-store.js';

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

/** What the kept account reads of a run. */
type PickRun = Pick<TurnRun, 'sessionId' | 'chatSeq' | 'accountRef' | 'origin'>;

/**
 * A run's saved start as its hand-over reads it. Only a chat's first send names
 * the account a person picked, so a later send of theirs that names none
 * carries the chat's last pick until a turn of the chat has finished
 * (DOR-5849). From then on the chat's own transcript says which account it is on.
 *
 * Nobody else's start carries it: an agent may not choose every account a
 * person may, DorkOS credits above all. "A person" is the owner while sign-up
 * allows one account; if it ever allows more, credits need an owner check here.
 *
 * @param runs - The run record.
 * @param run - The run being handed over.
 * @param payload - Its saved `start_turn` payload.
 */
export function startToHandOver(
  runs: Pick<RunStore, 'listForChat'>,
  run: PickRun,
  payload: unknown
): ReturnType<typeof StartPayloadSchema.safeParse> {
  const start = StartPayloadSchema.safeParse(payload);
  if (!start.success || start.data.accountHint !== undefined || run.accountRef !== null)
    return start;
  const accountHint = pickedAccountOf(runs, run);
  return accountHint === undefined
    ? start
    : { success: true, data: { ...start.data, accountHint } };
}

/** The account a person last picked for a chat no turn has finished in, when this run may use it. */
function pickedAccountOf(runs: Pick<RunStore, 'listForChat'>, run: PickRun): string | undefined {
  if (run.origin === null) return undefined;
  const resumes = run.origin.kind === 'account-resume';
  if (!resumes && !personTyped(run.origin)) return undefined;
  const earlier = runs.listForChat(run.sessionId).filter((other) => other.chatSeq < run.chatSeq);
  // A resume goes on from the turn just before it, whoever sent that one.
  return lastPickIn(earlier, resumes ? earlier.slice(-1) : earlier);
}

/** The last pick in `from`, unless a turn of `turns` has finished. */
function lastPickIn(turns: readonly TurnRun[], from = turns): string | undefined {
  if (turns.some((turn) => turn.ending === 'completed')) return undefined;
  const pick = from.filter(carriesPick).at(-1)?.accountRef;
  // A `doe:` account is a profile its runtime already keeps for the chat.
  return pick && !pick.startsWith('doe:') ? pick : undefined;
}

/**
 * The account a person's next send in a chat goes on when it names none, so a
 * sign-in started there is for that same account (DOR-5849). `undefined` once a
 * turn has finished: the chat's own transcript answers from then on.
 *
 * @param runs - The run record.
 * @param chatId - The chat.
 */
export function keptPickOf(
  runs: Pick<RunStore, 'listForChat'>,
  chatId: string
): string | undefined {
  return lastPickIn(runs.listForChat(chatId));
}

/** Whether a run's account may stand as the chat's pick: a person sent it, or the chat was moved or resumed there. */
function carriesPick({ accountRef, origin }: PickRun): boolean {
  if (accountRef === null || origin === null) return false;
  return (
    personTyped(origin) || origin.kind === 'account-handoff' || origin.kind === 'account-resume'
  );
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
