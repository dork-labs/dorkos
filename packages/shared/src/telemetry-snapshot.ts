/**
 * The `workspace_snapshot` usage event (DOR-5072): once a UTC day, how an
 * install is set up, as coarse buckets and a few yes/no facts.
 *
 * Every count leaves as a bucket from `./telemetry-buckets`, never as itself,
 * and nothing here names an agent, a room, a person, a path or a link. For an
 * install linked to a DorkOS account (and only while its owner chose to link
 * usage data), the same values also land on the person as PostHog's `$set`.
 * That `$set` is closed: exactly the snapshot's own fields, each the same value
 * the event carries, and never together with `$process_person_profile: false`.
 * The send side and the dorkos.ai ingest both parse with these schemas, and the
 * ingest forwards only the `$set` it rebuilds with
 * {@link workspaceSnapshotPersonSet}.
 *
 * Several computers on one account each send their own snapshot; on the person,
 * the newest snapshot wins field by field. `tunnelRunning` and `pushOn` describe
 * a workspace, not who someone is.
 *
 * Pure Zod, so it runs in the browser, on the server and on the Edge.
 *
 * @module telemetry-snapshot
 */

import { z } from 'zod';

import { COUNT_BUCKETS } from './telemetry-buckets.js';
import { SEND_TIME_USAGE_FIELDS } from './telemetry-install-group.js';
import { TELEMETRY_RUNTIMES } from './telemetry-turn-usage.js';

/** Re-exported so a sender buckets with the same edges the schema checks. */
export {
  COUNT_BUCKETS,
  DURATION_BUCKETS,
  bucketCount,
  bucketDuration,
} from './telemetry-buckets.js';

/** The autonomy presets a snapshot can report (`runtimes.defaultTrustStop`). */
export const SNAPSHOT_AUTONOMY_PRESETS = ['ask', 'act', 'autonomy'] as const;

const countBucket = z.enum(COUNT_BUCKETS);

/** Each field of a snapshot, in the order the /telemetry page lists them. */
const workspaceSnapshotFields = {
  agents: countBucket,
  agentsCreated7d: countBucket,
  rooms: countBucket,
  directChats: countBucket,
  roomPeople: countBucket,
  chatConnections: countBucket,
  connectedApps: countBucket,
  schedules: countBucket,
  beatsOn: countBucket,
  workQueues: countBucket,
  miniApps: countBucket,
  packages: countBucket,
  workspaces: countBucket,
  // The one runtime list every usage event shares, `doe` included (DOR-5695),
  // each at most once: a repeat would count one runtime twice.
  runtimesConfigured: z
    .array(z.enum(TELEMETRY_RUNTIMES))
    .max(TELEMETRY_RUNTIMES.length)
    .refine((runtimes) => new Set(runtimes).size === runtimes.length, {
      message: 'each runtime at most once',
    }),
  cloudLinked: z.boolean(),
  tunnelRunning: z.boolean(),
  pushOn: z.boolean(),
  onboardingFinished: z.boolean(),
  autonomyPreset: z.enum(SNAPSHOT_AUTONOMY_PRESETS),
};

/** The snapshot's field names, the only keys its `$set` may carry. */
export const WORKSPACE_SNAPSHOT_FIELD_NAMES = Object.keys(workspaceSnapshotFields) as Array<
  keyof typeof workspaceSnapshotFields
>;

/** What a producer reports: the snapshot's own fields, strict. */
export const WorkspaceSnapshotProperties = z.strictObject(workspaceSnapshotFields);

/** A snapshot's own fields. */
export type WorkspaceSnapshot = z.infer<typeof WorkspaceSnapshotProperties>;

/** The person properties a linked install's snapshot sets: the same fields, strict. */
export const WorkspaceSnapshotPersonSetSchema = z.strictObject(workspaceSnapshotFields);

/** Whether two snapshot field values are the same (arrays compared in order). */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => item === b[i]);
  }
  return a === b;
}

/**
 * The wire properties of `workspace_snapshot`: the snapshot's fields, plus the
 * send-time `$process_person_profile: false` for an unlinked install or, for a
 * linked one, `$groups` and a `$set` copy. Never both, and a `$set` whose
 * values differ from the event's own is refused. The event-level `$groups`
 * rule is `refuseLooseInstallGroup` (`./telemetry-install-group`).
 */
export const WorkspaceSnapshotWireProperties = z
  .strictObject({
    ...workspaceSnapshotFields,
    ...SEND_TIME_USAGE_FIELDS,
    $set: WorkspaceSnapshotPersonSetSchema.optional(),
  })
  .superRefine((properties, ctx) => {
    const personSet = properties.$set;
    if (personSet === undefined) return;
    if (properties.$process_person_profile !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['$set'],
        message: '$set cannot ride with $process_person_profile',
      });
    }
    for (const field of WORKSPACE_SNAPSHOT_FIELD_NAMES) {
      if (!sameValue(personSet[field], properties[field])) {
        ctx.addIssue({
          code: 'custom',
          path: ['$set', field],
          message: 'must equal the event value',
        });
      }
    }
  });

/**
 * A fresh `$set` built from a snapshot's own field values, copying nothing
 * else. The sender attaches it for a linked install; the ingest forwards this,
 * never the `$set` it received.
 *
 * @param snapshot - Checked snapshot fields (any extra keys are left out).
 */
export function workspaceSnapshotPersonSet(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    agents: snapshot.agents,
    agentsCreated7d: snapshot.agentsCreated7d,
    rooms: snapshot.rooms,
    directChats: snapshot.directChats,
    roomPeople: snapshot.roomPeople,
    chatConnections: snapshot.chatConnections,
    connectedApps: snapshot.connectedApps,
    schedules: snapshot.schedules,
    beatsOn: snapshot.beatsOn,
    workQueues: snapshot.workQueues,
    miniApps: snapshot.miniApps,
    packages: snapshot.packages,
    workspaces: snapshot.workspaces,
    runtimesConfigured: [...snapshot.runtimesConfigured],
    cloudLinked: snapshot.cloudLinked,
    tunnelRunning: snapshot.tunnelRunning,
    pushOn: snapshot.pushOn,
    onboardingFinished: snapshot.onboardingFinished,
    autonomyPreset: snapshot.autonomyPreset,
  };
}
