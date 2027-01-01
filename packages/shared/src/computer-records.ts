/**
 * Records the computer reports on the turn port's facts sink, for the space
 * side to write (spec `computer-side-starts-alone` §5.5).
 *
 * Run facts (`RunFact` in `turn-port.ts`) move a run through its states.
 * A record is everything else a computer produces that the space side keeps:
 * tool use, Activity, notices, marks and so on. Each kind arrives with the step
 * that moves its producer; C10 adds the first, `background_work_registered`
 * (§5.1, condition 1), and C13 the rest.
 *
 * Every record says who acted and when it happened on the computer, and names
 * its run when it has one. Plain data only, strict, like every turn-port value.
 *
 * **Every field is a claim** (security K3). The space-side writer stamps the
 * computer it came from, checks the actor and the run against that computer and
 * the run record, and refuses what does not match. A background-work
 * registration is accepted only while its run is live, and once per item; the
 * background deadline counts from the space side's own end time, never from a
 * time a record carries. Every string is bounded here.
 *
 * Not to be confused with `space-computers.ts`, which holds the space's own
 * records about its computers: this file is only what a computer reports.
 *
 * @module shared/computer-records
 */
import { z } from 'zod';
import { BackgroundTaskTypeSchema } from './schemas.js';
import { BackgroundWorkIdSchema } from './tools-port.js';
import { RunIdSchema } from './turn-port.js';
import {
  ActivityRecordSchema,
  ConfigWriteRecordSchema,
  FullActionRecordSchema,
  McpSignInEvidenceRecordSchema,
  ToolUseRecordSchema,
} from './computer-records/audit.js';
import {
  ComputerRecordActorSchema,
  ComputerTimeSchema,
  RecordIdSchema,
} from './computer-records/base.js';
import {
  BeatNotedRecordSchema,
  ChatRekeyedRecordSchema,
  ChatRenamedRecordSchema,
  SeatFailedRecordSchema,
} from './computer-records/chat.js';
import { MarkRaisedRecordSchema, MarkRefusedRecordSchema } from './computer-records/marks.js';
import { NoticeRecordSchema } from './computer-records/notices.js';
import {
  ProjectConfigSeenRecordSchema,
  RelayEventRecordSchema,
} from './computer-records/reports.js';
import { RelayActionRecordSchema } from './computer-records/relay-action.js';
import { ChatCarriedOverRecordSchema } from './computer-records/carry-over.js';
import { LaunchChangeRecordSchema } from './computer-records/launch-change.js';
import { HeldTurnRecordSchema } from './computer-records/held-turn.js';
import {
  CodexFolderNestedRecordSchema,
  FullLoadRecordSchema,
  OwnFolderChangedRecordSchema,
  PackageHooksRecordSchema,
  PluginReloadedRecordSchema,
  RecordsLostRecordSchema,
  RunlessRefusalRecordSchema,
  RunlessRenameRecordSchema,
} from './computer-records/setup-lines.js';

export { ComputerRecordActorSchema, type ComputerRecordActor } from './computer-records/base.js';
export { mayRaiseOutsideMark } from './computer-records/marks.js';
export { COMPUTER_NOTICE_KINDS } from './computer-records/notices.js';
export { REMOTE_TOOL_INPUT_MAX } from './computer-records/audit.js';
export {
  HELD_TURN_WORDS,
  heldTurnLine,
  type HeldTurnEvent,
  type HeldTurnLine,
  type HeldTurnReason,
} from './computer-records/held-turn.js';
export {
  changedAgainLine,
  FULL_LOAD_LIMIT,
  fullLoadDid,
  pluginReloadLine,
  recordCount,
  renameRecord,
  SETUP_FILES_MAX,
  shownSetupFile,
  type FullLoadPart,
} from './computer-records/setup-lines.js';
export type {
  CarriedHoldRead,
  ClearedReadOwed,
  ConnectorReadScope,
  MarkRecordSource,
  MarkStartKind,
  OutsideFilePlace,
  ReadMarkSource,
} from './mark-source.js';
export { COMPUTER_RELAY_ACTIONS } from './computer-records/reports.js';
export {
  RELAY_ACTION_LINES,
  RELAY_ACTION_NAMES,
  RELAY_ACTION_REASONS,
  type RelayActionLine,
} from './computer-records/relay-action.js';
export {
  LAUNCH_CHANGE_ACTIONS,
  type LaunchChangeAction,
  LAUNCH_CHANGE_FIELDS,
  LAUNCH_REFUSAL_CODES,
} from './computer-records/launch-change.js';

/**
 * One piece of background work started for a run, registered as it starts.
 * Its task type is `workKind`, since `kind` names the record.
 * `backgroundWorkId` is the runtime's own id for it (its `taskId`); a helper's
 * chat and the tool call that started it are kept when the runtime names them,
 * so a later call from that helper can be matched to this item.
 */
const BackgroundWorkRegisteredSchema = z.strictObject({
  kind: z.literal('background_work_registered'),
  actor: ComputerRecordActorSchema,
  at: ComputerTimeSchema,
  runId: RunIdSchema,
  backgroundWorkId: BackgroundWorkIdSchema,
  workKind: BackgroundTaskTypeSchema,
  label: z.string().min(1).max(500),
  startedAt: ComputerTimeSchema,
  /** The event's `subagentSessionId`: on Claude Code the parent chat's id, never the helper's (C11-3). */
  subagentSessionId: z.string().min(1).max(200).optional(),
  toolUseId: z.string().min(1).max(200).optional(),
});

/**
 * A trigger the computer's pause held back (step W19; C17's `turn_held`). It
 * says what happened and where, never who: its actor is a runtime, and no
 * field names an agent or a person (Security Must 2 on C17). The space side
 * stamps the agent from its own run record, and only from a run of that chat
 * on the reporting computer; otherwise it writes the agent as unknown.
 */
const TurnHeldRecordSchema = z.strictObject({
  kind: z.literal('turn_held'),
  actor: z.strictObject({
    kind: z.literal('runtime'),
    runtime: z
      .string()
      .max(64)
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u),
  }),
  /** For display only: the home writes its own time. */
  at: ComputerTimeSchema,
  via: z.enum(['message', 'schedule', 'room', 'turn']),
  chatId: RecordIdSchema,
  runId: RunIdSchema.optional(),
});

/** Every record a computer reports, discriminated on `kind`. */
export const ComputerRecordSchema = z.discriminatedUnion('kind', [
  BackgroundWorkRegisteredSchema,
  ToolUseRecordSchema,
  ActivityRecordSchema,
  FullActionRecordSchema,
  ConfigWriteRecordSchema,
  McpSignInEvidenceRecordSchema,
  NoticeRecordSchema,
  MarkRaisedRecordSchema,
  MarkRefusedRecordSchema,
  SeatFailedRecordSchema,
  BeatNotedRecordSchema,
  ChatRekeyedRecordSchema,
  ChatRenamedRecordSchema,
  RelayEventRecordSchema,
  RelayActionRecordSchema,
  ChatCarriedOverRecordSchema,
  LaunchChangeRecordSchema,
  ProjectConfigSeenRecordSchema,
  TurnHeldRecordSchema,
  HeldTurnRecordSchema,
  OwnFolderChangedRecordSchema,
  PackageHooksRecordSchema,
  RecordsLostRecordSchema,
  FullLoadRecordSchema,
  CodexFolderNestedRecordSchema,
  RunlessRefusalRecordSchema,
  RunlessRenameRecordSchema,
  PluginReloadedRecordSchema,
]);

/** One record. See {@link ComputerRecordSchema}. */
export type ComputerRecord = z.infer<typeof ComputerRecordSchema>;

/** One record kind. */
export type ComputerRecordKind = ComputerRecord['kind'];

/** One record of a given kind. */
export type ComputerRecordOf<K extends ComputerRecordKind> = Extract<ComputerRecord, { kind: K }>;

/** Every record kind, in the union's order: what a complete sink takes. */
export const COMPUTER_RECORD_KINDS = ComputerRecordSchema.options.map(
  (option) => option.shape.kind.value
) as readonly ComputerRecordKind[];
