/**
 * What one `connectors.set_writes_back` call changes. A connected app has two switches for writes
 * an agent makes there without asking:
 *
 * - **writes back** (`writesBackUnasked`): an agent whose turn read only that app may write back to
 *   it (DOR-4794);
 * - **team writes** (`teamWritesUnasked`): agents the owner made may change issues and comments
 *   there whatever they read. It is turned on only for an account DorkOS can check
 *   (`access/team-writes-store.ts`).
 *
 * One call changes one switch: the field the body names. Neither ever sets the other. A body that
 * names `dismissesTeamWritesOffer` changes no switch: it is the owner's "Not now" to being asked
 * about team writes. It holds to the bars turning the switch on does, save confirming it's them,
 * since it gives no agent anything.
 *
 * Reached only from that capability, which only the owner in the app may call
 * (`owner-access-capabilities.ts`).
 *
 * @module services/connectors/owner-access/write-switches
 */
import { z } from 'zod';
import {
  ConnectorTeamWritesChangeRequestSchema,
  ConnectorTeamWritesChangeSchema,
  ConnectorTeamWritesDismissRequestSchema,
  ConnectorTeamWritesDismissSchema,
  ConnectorWritesBackChangeRequestSchema,
  ConnectorWritesBackChangeSchema,
} from '@dorkos/shared/connector-exclusion-schemas';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import {
  TEAM_WRITES_CHANGED_EVENT,
  type ConnectionWriteSwitches,
} from '../access/team-writes-store.js';
import {
  WritesBackUnsupportedAppError,
  type WritesBackConnection,
} from '../access/writes-back-store.js';
import {
  everyAgentActivityLink,
  serviceName,
  type EveryAgentActivitySink,
} from '../every-agent-activity.js';

/** Event type for writes back turned on or off for one connected app. */
const WRITES_BACK_CHANGED_EVENT = 'connectors.writes_back_changed';

/** The body: each shape is strict, so one that names two switches is refused. */
export const WriteSwitchRequestSchema = z.union([
  ConnectorWritesBackChangeRequestSchema,
  ConnectorTeamWritesChangeRequestSchema,
  ConnectorTeamWritesDismissRequestSchema,
]);
/** The body, as parsed. */
export type WriteSwitchRequest = z.infer<typeof WriteSwitchRequestSchema>;

/** The answer: its shape follows the field the body named. */
export const WriteSwitchAnswerSchema = z.union([
  ConnectorWritesBackChangeSchema,
  ConnectorTeamWritesChangeSchema,
  ConnectorTeamWritesDismissSchema,
]);
/** The answer, as parsed. */
export type WriteSwitchAnswer = z.infer<typeof WriteSwitchAnswerSchema>;

/** Which switch a call changes, and to what. */
interface SwitchChange {
  /** The switch, by the field that names it. */
  readonly field: 'writesBackUnasked' | 'teamWritesUnasked';
  /** The person's choice. */
  readonly on: boolean;
}

/** What the step-up is for, by switch: its bound operation and its reason. */
const TURN_ON = {
  writesBackUnasked: {
    op: 'writes-back-unasked',
    reason: 'Let an agent that only read this app write back to it without asking.',
  },
  teamWritesUnasked: {
    op: 'team-writes-unasked',
    reason: 'Let agents you made change issues and comments in this app without asking.',
  },
} as const;

/** The switch a body changes, by the field it names, or `dismisses` for "Not now". */
function changeOf(request: WriteSwitchRequest): SwitchChange | 'dismisses' {
  if ('dismissesTeamWritesOffer' in request) return 'dismisses';
  if ('teamWritesUnasked' in request) {
    return { field: 'teamWritesUnasked', on: request.teamWritesUnasked };
  }
  return { field: 'writesBackUnasked', on: request.writesBackUnasked };
}

/**
 * How a call is held. `turns-on` gives agents more power, so it waits for the owner and never
 * answers the network. `not-now` changes no switch, so there is nothing to confirm, but it never
 * answers the network either. `turns-off` only takes power away.
 *
 * @param request - The parsed body.
 */
export function switchStepOf(request: WriteSwitchRequest): 'turns-on' | 'turns-off' | 'not-now' {
  const change = changeOf(request);
  if (change === 'dismisses') return 'not-now';
  return change.on ? 'turns-on' : 'turns-off';
}

/**
 * What the owner confirms when a call turns a switch on. An app whose writes can be sends is
 * refused before anyone is asked to confirm (DOR-4794), and so is an account DorkOS can't check
 * yet.
 *
 * @param store - The two switches.
 * @param owner - The verified owner.
 * @param connectionId - The connected app.
 * @param request - The parsed body.
 */
export function turnOnStatement(
  store: ConnectionWriteSwitches,
  owner: ConnectorOwnerAuthority,
  connectionId: string,
  request: WriteSwitchRequest
) {
  const change = changeOf(request);
  if (change === 'dismisses' || !change.on) {
    throw new Error('Only turning a switch on waits for the owner.');
  }
  if (change.field === 'teamWritesUnasked') {
    store.assertTeamWritesCanTurnOn(owner, connectionId);
  } else if (!store.readWritesBack(owner, connectionId).supported) {
    throw new WritesBackUnsupportedAppError();
  }
  const { op, reason } = TURN_ON[change.field];
  return { target: connectionId, input: { op, connectionId, on: true }, reason };
}

/** The change's Activity line, one event type per switch. */
async function record(
  activity: EveryAgentActivitySink | undefined,
  connection: WritesBackConnection,
  { field, on }: SwitchChange
): Promise<void> {
  const app = `${serviceName(connection.toolkit)} (${connection.label})`;
  const team = field === 'teamWritesUnasked';
  const turnedOn = team
    ? `Let agents you made change issues and comments in ${app} without asking`
    : `Let agents that only read ${app} write back to it without asking`;
  const turnedOff = team
    ? `Agents you made ask again before changing issues and comments in ${app}`
    : `Agents ask again before writing back to ${app}`;
  await activity?.emit({
    // Only a person reaches this door.
    actorType: 'user',
    actorLabel: 'You',
    category: 'permissions',
    eventType: team ? TEAM_WRITES_CHANGED_EVENT : WRITES_BACK_CHANGED_EVENT,
    resourceType: 'connection',
    resourceId: connection.id,
    resourceLabel: app,
    summary: on ? turnedOn : turnedOff,
    linkPath: everyAgentActivityLink(connection.id),
    metadata: { connectionId: connection.id, [field]: on },
  });
}

/**
 * Make the change the body names, write its Activity line when it changed anything, and answer
 * with what it did. "Not now" is remembered and leaves no line.
 *
 * @param doors - The two switches and the Activity trail.
 * @param owner - The verified owner.
 * @param connectionId - The connected app.
 * @param request - The parsed body.
 */
export async function applySwitchRequest(
  doors: { writesBack: ConnectionWriteSwitches; activity?: EveryAgentActivitySink },
  owner: ConnectorOwnerAuthority,
  connectionId: string,
  request: WriteSwitchRequest
): Promise<WriteSwitchAnswer> {
  const { writesBack: store, activity } = doors;
  const now = new Date();
  const change = changeOf(request);
  if (change === 'dismisses') return store.dismissTeamWritesOffer(owner, connectionId, now);
  if (change.field === 'teamWritesUnasked') {
    const done = store.setTeamWritesConfirmed(owner, connectionId, change.on, now);
    if (done.change.changed) await record(activity, done.connection, change);
    return done.change;
  }
  const done = store.setWritesBack(owner, connectionId, change.on, now);
  if (done.change.changed) await record(activity, done.connection, change);
  return done.change;
}
