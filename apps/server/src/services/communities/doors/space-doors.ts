/**
 * What the `spaces.*` capabilities share (DOR-4978): which space a call is about, how each is
 * declared, what each can answer, and how a failure in a space reads.
 *
 * @module services/communities/doors/space-doors
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { CommunityRefSchema, type CommunityRef } from '@dorkos/shared/community-adapter';

import {
  CapabilityToolError,
  spaceOwnerOf,
  type CapabilityDefinition,
} from '../../core/capabilities/capability-definition.js';
import type { CommunityRefusalAction } from '../remote/community-refusal.js';
import { connectionNotFoundProblem } from './connection-problem.js';
import { spaceProblem } from './space-access.js';
import { SPACE_PROBLEM_REBUILDS, spaceProblemError } from './space-problem-refusal.js';

/** The space a call is about. Checked by the handler, so a bad one answers 404. */
export const spaceRefField = z
  .string()
  .describe('The space connection, as `GET /api/community-connections` names it.');

/** One of the owner's agents, by its id on this computer. */
export const localAgentIdField = z.string().describe('The agent’s id on this computer.');

/** A room in the space, by its id there. */
export const spaceRoomIdField = z.string().describe('The room’s id in the space.');

/** Said about an agent this install hasn't added to the space, or has removed. */
export const AGENT_NOT_ADDED = 'That agent isn’t in this space.';

/** What a call acts for: this DorkOS's owner, and the space it names. */
export interface SpaceTarget {
  /** The owner's local author id. */
  owner: string;
  /** The connection the call names. */
  ref: CommunityRef;
}

/**
 * The owner and the space a call is about. A ref that is not path-safe answers as one that names no
 * connection.
 *
 * @param personBar - `context.personBar`, the `space-owner` bar's own pass.
 * @param ref - The ref as the caller sent it.
 */
export function spaceTargetOf(personBar: unknown, ref: string): SpaceTarget {
  const owner = spaceOwnerOf(personBar);
  const parsed = CommunityRefSchema.safeParse(ref);
  if (!parsed.success) throw spaceProblemError(connectionNotFoundProblem());
  return { owner, ref: parsed.data };
}

/**
 * Do one thing in a space, with any failure in plain words of our own: never adapter or credential
 * state, or anything the space wrote.
 *
 * @param work - What to do.
 * @param action - What the person tried, for a refusal worded about it.
 */
export async function withSpaceProblems<T>(
  work: () => Promise<T>,
  action?: CommunityRefusalAction
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CapabilityToolError) throw error;
    throw spaceProblemError(spaceProblem(error, action));
  }
}

/**
 * The refusal for something that is not there.
 *
 * @param detail - Which thing, in one sentence.
 */
export function spaceNotFound(detail: string): CapabilityToolError {
  return spaceProblemError(problemBody('not_found', { detail }));
}

/** Said in every description: who may ask, and how it reaches the space. */
export const OWNER_ONLY =
  ' Only the owner of this DorkOS, as a person: with login on, from their signed-in browser; ' +
  'with login off, at this computer. No agent can. The call uses the owner’s own connection to ' +
  'the space, and no space credential is in the answer.';

/** Why these have no permission area: no agent can call one. */
export const OWNER_NOTE = 'the owner’s own side of a space; every agent is refused';

/**
 * One capability's path under `/api/communities/{ref}`, behind the owner's bar and the spaces
 * switch.
 *
 * @param method - The HTTP method.
 * @param path - The path below the space.
 */
export function spaceDoor(method: HttpSurface['method'], path: string) {
  return {
    method,
    path: `/api/communities/{ref}${path}`,
    audience: 'person',
    callerBar: 'space-owner',
    spaceGate: 'ref',
  } as const satisfies HttpSurface;
}

/** What every one of these can answer: the owner check, the spaces switch, and the space's refusal. */
export const SPACE_ERRORS = {
  400: {
    description:
      '`invalid_request`: the input failed its checks, or the space refused the request in a way ' +
      'not listed here',
  },
  403: {
    description:
      '`person_only` (with login on, no signed-in browser session came with the request; or an ' +
      'agent asked), `operator_only` (with login off, the caller is not at this computer), ' +
      '`owner_only` (the caller is not the owner of this DorkOS), `forbidden` (the connection or ' +
      'the space does not allow it), `space_muted` or `space_rules_not_accepted`',
  },
  404: {
    description:
      '`spaces_disabled` (spaces are off, and this is not the official space) or `not_found` (no ' +
      'connection of this owner has that ref, or the agent, room or message is not there)',
  },
  409: {
    description:
      '`reconnect_required` (the sign-in at the space ended), `space_limit_reached`, ' +
      '`space_unsupported`, `space_not_open` or `reply_on_top_level_only`',
  },
  410: { description: '`space_deleted`: the space was deleted' },
  412: {
    description:
      '`owner_changed` (the optional `X-DorkOS-Community-Owner` header, the owner id the app last ' +
      'read, names someone who is no longer the owner: reload), or `precondition_failed` (the ' +
      'space changed since it was read)',
  },
  413: { description: '`request_too_large`: the space found it too large' },
  415: { description: '`unsupported_media_type`: the space does not take that type' },
  423: {
    description: '`space_taken_down`, `space_suspended`, `space_on_hold` or `space_read_only`',
  },
  426: { description: '`invalid_request`: the space did not accept the request' },
  429: {
    description:
      '`rate_limited` or `space_slow_mode`, with `Retry-After` when the space gave a wait',
  },
  502: {
    description: '`upstream_unavailable`: the space cannot be reached right now',
    rebuilds: SPACE_PROBLEM_REBUILDS,
  },
} as const satisfies CapabilityDefinition['httpErrors'];
