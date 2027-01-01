/**
 * A chat a caller other than the person started, or was refused, as another
 * computer reports it (Security's S7 ruling, C23b part 2b). Today's Mac writes
 * each as an audit row with the folder and the launcher in full; a computer
 * whose home is another sends only closed lists and ids, and the home writes
 * the row in its own words, attributed to the run's agent as a claim.
 *
 * No free text crosses: the action, the outcome, the refusal and each change's
 * field are closed lists; every value is an id when it is one, else a digest
 * (`sha256:` and 24 hex), never a raw path.
 *
 * @module shared/computer-records/launch-change
 */
import { z } from 'zod';
import { recordBase, RecordIdSchema } from './base.js';

/** What a launch row records: a new chat, a fork, or a message waiting in a chat. */
export const LAUNCH_CHANGE_ACTIONS = ['session.launch', 'session.fork', 'session.queue'] as const;

/** One of {@link LAUNCH_CHANGE_ACTIONS}. */
export type LaunchChangeAction = (typeof LAUNCH_CHANGE_ACTIONS)[number];

/** Which place rule refused a launch: `launchPlaceRefusal`'s own codes. */
export const LAUNCH_REFUSAL_CODES = [
  'NOT_THE_CALLER',
  'OTHER_AGENTS_FOLDER',
  'OTHER_AGENTS_CHAT',
  'UNIDENTIFIED_LAUNCHER',
  'PROTECTED_FOLDER',
] as const;

/** The fields a launch row may name: who launched it, and where it would stand. */
export const LAUNCH_CHANGE_FIELDS = ['launchedBy', 'cwd', 'agentPath', 'chatAgent'] as const;

/** One field of a launch, its value an id or a digest. */
const LaunchFieldSchema = z.strictObject({
  field: z.enum(LAUNCH_CHANGE_FIELDS),
  /** An id as it is, else `sha256:` and a digest: never a path. */
  after: RecordIdSchema,
});

/** One launch or refused launch, by closed lists and ids only. */
export const LaunchChangeRecordSchema = z
  .strictObject({
    ...recordBase('launch_change'),
    action: z.enum(LAUNCH_CHANGE_ACTIONS),
    outcome: z.enum(['ok', 'refused']),
    /** Which rule refused it: only on a refusal. */
    refusal: z.enum(LAUNCH_REFUSAL_CODES).optional(),
    /** The chat it was for, by id or digest. */
    sessionRef: RecordIdSchema,
    /** Each field at most once. */
    change: z.array(LaunchFieldSchema).max(LAUNCH_CHANGE_FIELDS.length),
  })
  .refine((record) => (record.outcome === 'refused') === (record.refusal !== undefined), {
    path: ['refusal'],
    message: 'a refusal names its rule, and only a refusal does',
  })
  .refine(
    (record) => new Set(record.change.map((one) => one.field)).size === record.change.length,
    {
      path: ['change'],
      message: 'each field at most once',
    }
  );
