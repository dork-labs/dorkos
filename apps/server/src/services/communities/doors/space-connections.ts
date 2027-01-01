/**
 * What the space connection capabilities share (DOR-4978): the connections, the listing and the
 * saved navigation they work with, how each is declared, and how a failure reads.
 *
 * @module services/communities/doors/space-connections
 */
import { CommunityRefSchema, type CommunityRef } from '@dorkos/shared/community-adapter';
import type { HttpSurface, SpaceGate } from '@dorkos/shared/capabilities';

import {
  CapabilityToolError,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHttpError } from '../../core/capabilities/declarations/refusal-sentences.js';
import type { CommunityNavigationPreferenceService } from '../community-navigation-preferences.js';
import type { RemoteCommunityPairingService } from '../remote/pairing-service.js';
import type { ConnectionDirectory } from './connection-directory.js';
import { connectionNotFoundProblem, connectionProblem } from './connection-problem.js';
import { SPACE_PROBLEM_REBUILDS, spaceProblemError } from './space-problem-refusal.js';

/** What the space connection capabilities work with. */
export interface SpaceConnections {
  /** The stored connections, and pairing with a space. */
  connections: Pick<
    RemoteCommunityPairingService,
    | 'list'
    | 'status'
    | 'start'
    | 'poll'
    | 'submitCode'
    | 'cancel'
    | 'disconnect'
    | 'disconnectImpact'
  >;
  /** The connections as a listing shows them. */
  directory: ConnectionDirectory;
  /** The owner's saved order of spaces and last places. */
  navigation: Pick<
    CommunityNavigationPreferenceService,
    'get' | 'move' | 'remember' | 'rememberInstallation' | 'resolve'
  >;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The owner's space connections, built on first use. */
    spaceConnections?: () => SpaceConnections;
  }
}

/**
 * The space connections a call works with.
 *
 * @param deps - The capability's deps.
 */
export function spaceConnectionsOf(deps: CapabilityDeps): SpaceConnections {
  if (!deps.spaceConnections)
    throw new Error('Space connection capability invoked without its deps.');
  return deps.spaceConnections();
}

/**
 * The connection a call names. One that is not path-safe answers as one that names no connection.
 *
 * @param ref - The ref as the caller sent it.
 */
export function connectionRefOf(ref: string): CommunityRef {
  const parsed = CommunityRefSchema.safeParse(ref);
  if (!parsed.success) throw spaceProblemError(connectionNotFoundProblem());
  return parsed.data;
}

/**
 * Do one thing with a connection, with any failure put in this group's own words.
 *
 * @param work - What to do.
 */
export async function withConnectionProblems<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CapabilityToolError) throw error;
    throw spaceProblemError(connectionProblem(error));
  }
}

/** Said in every description: who may ask. */
export const OWNER_ONLY =
  ' Only the owner of this DorkOS, as a person: with login on, from their signed-in browser; ' +
  'with login off, at this computer. No agent can.';

/** Why these have no permission area: no agent can call one. */
export const OWNER_NOTE = 'the owner’s own space connections; every agent is refused';

/**
 * One capability's path under `/api/community-connections`, behind the owner's bar.
 *
 * @param method - The HTTP method.
 * @param path - The path below the group.
 * @param spaceGate - What answers while spaces are off.
 */
export function connectionDoor(
  method: HttpSurface['method'],
  path: string,
  spaceGate: SpaceGate
): HttpSurface {
  return {
    method,
    path: `/api/community-connections${path}`,
    audience: 'person',
    callerBar: 'space-owner',
    spaceGate,
  };
}

/** What every one of these can answer: the owner check, the spaces switch, and a failure. */
export const CONNECTION_ERRORS = {
  400: { description: '`invalid_request`: the space’s address is not one DorkOS can use' },
  403: {
    description:
      '`person_only` (with login on, no signed-in browser session came with the request; or an ' +
      'agent asked), `operator_only` (with login off, the caller is not at this computer), or ' +
      '`owner_only` (the caller is not the owner of this DorkOS)',
  },
  404: {
    description:
      '`spaces_disabled` (spaces are off, and this is not the official space) or `not_found` ' +
      '(no connection of this owner has that ref)',
  },
  409: {
    description:
      '`pairing_busy` (another check of this connection is still running: keep waiting) or ' +
      '`reconnect_required` (the connection needs a reconnect)',
  },
  412: {
    description:
      '`owner_changed`: the optional `X-DorkOS-Community-Owner` header, the owner id the app ' +
      'last read, names someone who is no longer the owner. Reload',
  },
  502: {
    description:
      '`upstream_unavailable`: the space could not be reached, or answered in a way DorkOS ' +
      'could not use',
    rebuilds: SPACE_PROBLEM_REBUILDS,
  },
} as const satisfies Partial<Record<number, CapabilityHttpError>>;
