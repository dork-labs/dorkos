/**
 * Record kinds only another computer reports (step W14): its relay's own
 * events, and a runtime's project config it saw. Each carries kinds, ids and
 * counts, never text: the home writes the line from its own table, labelled
 * as that computer's. A Mac's own producers keep writing their rows directly.
 *
 * @module shared/computer-records/reports
 */
import { z } from 'zod';
import { ComputerTimeSchema, recordBase, RecordIdSchema, RecordPathSchema } from './base.js';

/**
 * What another computer's relay may report: a closed list in its own
 * namespace, so no action names one of this home's own relay rows.
 */
export const COMPUTER_RELAY_ACTIONS = [
  'computer_relay.device.new',
  'computer_relay.home.refused',
  'computer_relay.passkey.added',
  'computer_relay.passkey.removed',
] as const;

/** The id field each relay action carries, and no other. */
const RELAY_ACTION_FIELD = {
  'computer_relay.device.new': 'deviceRef',
  'computer_relay.home.refused': 'refusal',
  'computer_relay.passkey.added': 'keyRef',
  'computer_relay.passkey.removed': 'keyRef',
} as const satisfies Record<(typeof COMPUTER_RELAY_ACTIONS)[number], string>;

/** The fields a relay event may carry besides its action. */
const RELAY_EVENT_FIELDS = ['refusal', 'deviceRef', 'keyRef'] as const;

/** One event of another computer's relay: ids only, acted by the computer itself. */
export const RelayEventRecordSchema = z
  .strictObject({
    kind: z.literal('relay_event'),
    /** Always the computer itself, never a person. */
    actor: z.strictObject({ kind: z.literal('runtime'), runtime: z.literal('dorkos') }),
    at: ComputerTimeSchema,
    /** Never set: a relay event belongs to no run or chat. */
    runId: z.undefined().optional(),
    /** Never set: a relay event belongs to no run or chat. */
    chatId: z.undefined().optional(),
    action: z.enum(COMPUTER_RELAY_ACTIONS),
    /** Why its home refused it: only on `computer_relay.home.refused`. */
    refusal: z.enum(['unrecognised', 'unproved', 'duplicate']).optional(),
    /** The computer's own device id: only on `computer_relay.device.new`. */
    deviceRef: RecordIdSchema.optional(),
    /** The computer's own key id: only on the passkey actions. */
    keyRef: RecordIdSchema.optional(),
  })
  .superRefine((record, ctx) => {
    const wanted = RELAY_ACTION_FIELD[record.action];
    for (const field of RELAY_EVENT_FIELDS) {
      const present = record[field] !== undefined;
      if (present !== (field === wanted)) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: field === wanted ? `${record.action} needs ${field}` : `not on ${record.action}`,
        });
      }
    }
  });

/** The project config a runtime loads that DorkOS shows a line about. */
const PROJECT_CONFIG_ACTIVITIES = [
  'codex_project_config.loaded',
  'opencode_project_plugins.restarted',
] as const;

/** A runtime's project config on another computer: a kind, a folder, a count and a digest. */
export const ProjectConfigSeenRecordSchema = z.strictObject({
  ...recordBase('project_config_seen'),
  activityKind: z.enum(PROJECT_CONFIG_ACTIVITIES),
  /** The folder on that computer; the home shows its last segment only. */
  folder: RecordPathSchema,
  /** How many config files (Codex) or plugin folders (OpenCode). */
  fileCount: z.number().int().min(1).max(64),
  /** sha256 over the sorted list of their paths. */
  filesDigest: z.string().regex(/^[0-9a-f]{64}$/u),
});
