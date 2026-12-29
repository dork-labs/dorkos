/**
 * What the owner's decisions about one space work with (DOR-4978): who may wake their agents there
 * and where, what teammates' turns may cost, and whether the app can manage it. A failure to read or
 * save one is logged and answered in its own fixed sentence.
 *
 * @module services/communities/doors/space-owner-settings
 */
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import type { CommunityRef } from '@dorkos/shared/community-adapter';
import { COMMUNITY_ANSWER_IN_MAX } from '@dorkos/shared/community-connections';
import { CommunityTeammateSpendSchema } from '@dorkos/shared/community-teammates';

import { logger, logError } from '../../../lib/logger.js';
import {
  CapabilityToolError,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { RemoteAdministerCredentials } from '../remote/administer/administer-credentials.js';
import { RemoteConnectionNotFoundError } from '../remote/connection-store.js';
import {
  getRemoteAdministerCredentials,
  getRemoteCommunityEnrollmentStore,
  getRemoteWakePolicy,
  getTeammateSpend,
} from '../remote/state.js';
import { getSpaceSettingsReader, type SpaceSettingsReader } from '../remote/settings/index.js';
import type { TeammateSpend } from '../remote/wake/teammate-spend.js';
import type { RemoteWakePolicy } from '../remote/wake/wake-policy.js';
import { connectionNotFoundProblem, connectionProblem } from './connection-problem.js';
import { SPACE_ERRORS } from './space-doors.js';
import { spaceProblemError } from './space-problem-refusal.js';

/** What these capabilities work with. Each is looked up per call, so composing reads no disk. */
export interface SpaceOwnerSettings {
  /** Who may wake the owner's agents, and where. */
  wakePolicy: () => Pick<
    RemoteWakePolicy,
    'get' | 'set' | 'setByDorkos' | 'getAnswerIn' | 'setAnswerIn'
  >;
  /** What teammates' turns may cost, and have cost this month. */
  teammateSpend: () => Pick<TeammateSpend, 'summary' | 'setLimit'>;
  /** Whether the owner has an agent enrolled in a space, from this computer's own records. */
  hasAgentsHere: (ref: CommunityRef, owner: string) => boolean;
  /** Whether a connection holds the space's manage credential, never the credential. */
  administer: () => Pick<RemoteAdministerCredentials, 'state'>;
  /** The space's own settings, members and rules. */
  spaceSettings: () => Pick<SpaceSettingsReader, 'read'>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The owner's settings for each space. A test gives its own; else the app's. */
    spaceOwnerSettings?: Partial<SpaceOwnerSettings>;
  }
}

/** The app's own. */
const APP: SpaceOwnerSettings = {
  wakePolicy: () => getRemoteWakePolicy(),
  teammateSpend: () => getTeammateSpend(),
  hasAgentsHere: (ref, owner) => {
    try {
      return getRemoteCommunityEnrollmentStore().activeForOwner(ref, owner).length > 0;
    } catch {
      // No enrollments known reads as none.
      return false;
    }
  },
  administer: () => getRemoteAdministerCredentials(),
  spaceSettings: () => getSpaceSettingsReader(),
};

/**
 * The owner's space settings a call works with.
 *
 * @param deps - The capability's deps.
 */
export function spaceOwnerSettingsOf(deps: CapabilityDeps): SpaceOwnerSettings {
  return { ...APP, ...deps.spaceOwnerSettings };
}

/** Said in every description here: who may ask. */
export const SETTING_OWNER_ONLY =
  ' Only the owner of this DorkOS, as a person: with login on, from their signed-in browser; ' +
  'with login off, at this computer. No agent can.';

/**
 * One capability's path under `/api/community-connections/{ref}`, behind the owner's bar and the
 * spaces switch.
 *
 * @param method - The HTTP method.
 * @param path - The path below the connection.
 */
export function connectionSettingDoor(method: HttpSurface['method'], path: string) {
  return {
    method,
    path: `/api/community-connections/{ref}${path}`,
    params: { ref: 'ref' },
    audience: 'person',
    callerBar: 'space-owner',
    spaceGate: 'ref',
  } as const satisfies HttpSurface;
}

/** What each of these can answer: the owner check, the spaces switch, and no such connection. */
export const CONNECTION_SETTING_ERRORS = {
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
  412: {
    description:
      '`owner_changed`: the optional `X-DorkOS-Community-Owner` header, the owner id the app ' +
      'last read, names someone who is no longer the owner. Reload',
  },
} as const;

/** The same for a setting kept on this computer, which never asks the space. */
export const SAVED_SETTING_ERRORS = {
  ...CONNECTION_SETTING_ERRORS,
  404: { ...CONNECTION_SETTING_ERRORS[404], rebuilds: SPACE_ERRORS[502].rebuilds },
} as const;

/** What the wake setting can answer: a failure reads as the connection routes' own. */
export const WAKE_SETTING_ERRORS = {
  ...CONNECTION_SETTING_ERRORS,
  409: { description: '`reconnect_required`: the connection needs a reconnect' },
  502: SPACE_ERRORS[502],
};

/**
 * The channels where any post wakes the owner's agents, as they are kept: already trimmed,
 * lowercased and without a leading `#`, each once.
 */
export const SavedAnswerInSchema = z.strictObject({
  answerIn: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/))
    .max(COMMUNITY_ANSWER_IN_MAX)
    .describe('Channel names. Empty, the default, means a mention is needed everywhere.'),
});

/** What can fail inside this computer, each with its log line and the sentence it answers. */
const SAVED_SETTING_FAILURES = {
  ANSWER_IN_FAILED: {
    log: '[Communities] Could not read or save where agents answer',
    detail: 'Couldn’t save where your agents answer. Try again.',
  },
  TEAMMATE_LIMIT_FAILED: {
    log: '[Communities] Could not read or save the teammates’ limit',
    detail: 'Couldn’t save the monthly limit. Try again.',
  },
  ADMINISTER_FAILED: {
    log: '[Communities] Could not read whether the app manages a space',
    detail: 'Couldn’t check this space. Try again.',
  },
} as const;

type SavedSettingFailure = keyof typeof SAVED_SETTING_FAILURES;

/**
 * The declared `500` for a setting that could not be read or saved.
 *
 * @param code - Which failure.
 * @param description - What it means, for the API document.
 */
export function savedSettingError(code: SavedSettingFailure, description: string) {
  const { detail } = SAVED_SETTING_FAILURES[code];
  return { description, says: { [code]: { code: 'internal_error', detail } } } as const;
}

/**
 * Read or save one of the owner's settings: a connection that isn't there answers `404`, a refusal
 * of the handler's own passes through, and anything else is logged and answers its `500`.
 *
 * @param code - Which failure to answer.
 * @param work - What to do.
 */
export async function withSavedSetting<T>(
  code: SavedSettingFailure,
  work: () => Promise<T>
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CapabilityToolError) throw error;
    if (error instanceof RemoteConnectionNotFoundError) {
      throw spaceProblemError(connectionNotFoundProblem());
    }
    const { log, detail } = SAVED_SETTING_FAILURES[code];
    logger.warn(log, logError(error));
    throw new CapabilityToolError({ code, error: detail });
  }
}

/**
 * Read or save who may wake the owner's agents, with any failure in the connection routes' words.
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

/**
 * One space's limit and spending, as it stands.
 *
 * @param deps - The capability's deps.
 * @param ref - The connection.
 * @param owner - The owner's local author id.
 */
export async function readTeammateSpend(deps: CapabilityDeps, ref: CommunityRef, owner: string) {
  const { teammateSpend, hasAgentsHere } = spaceOwnerSettingsOf(deps);
  return CommunityTeammateSpendSchema.parse({
    ...(await teammateSpend().summary(ref, owner)),
    hasAgentsHere: hasAgentsHere(ref, owner),
  });
}
