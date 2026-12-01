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
import { RelayAgentIdSchema } from './session-relay.js';
import { BackgroundWorkIdSchema } from './tools-port.js';
import { RunIdSchema } from './turn-port.js';

/** Who did what a record reports: an agent, by its Mesh id, or a runtime acting for an agentless chat. */
export const ComputerRecordActorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('agent'), agentId: RelayAgentIdSchema }),
  z.strictObject({ kind: z.literal('runtime'), runtime: z.string().min(1).max(64) }),
]);

/** See {@link ComputerRecordActorSchema}. */
export type ComputerRecordActor = z.infer<typeof ComputerRecordActorSchema>;

/** Milliseconds since the epoch, on the computer's clock. */
const ComputerTimeSchema = z.number().int().nonnegative();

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
  subagentSessionId: z.string().min(1).max(200).optional(),
  toolUseId: z.string().min(1).max(200).optional(),
});

/** Every record a computer reports, discriminated on `kind`. */
export const ComputerRecordSchema = z.discriminatedUnion('kind', [BackgroundWorkRegisteredSchema]);

/** One record. See {@link ComputerRecordSchema}. */
export type ComputerRecord = z.infer<typeof ComputerRecordSchema>;

/** One record kind. */
export type ComputerRecordKind = ComputerRecord['kind'];
