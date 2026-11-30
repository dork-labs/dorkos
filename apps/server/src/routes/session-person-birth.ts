/** Keep a person's acknowledged chat tied to its exact source until first binding. */
import type { MeshCore } from '@dorkos/mesh';
import type { Problem } from '@dorkos/shared/problem';
import type { RequestFacts } from '../http/request-facts.js';
import { BoundaryError, validateBoundaryOrDorkHome } from '../lib/boundary.js';
import { clearsTheAgentBar } from '../lib/caller-authority.js';
import { readOwnerAccount } from '../services/core/auth/index.js';
import { PreparedSettingsWriteError } from '../services/core/runtime-seam/prepared-settings-write.js';
import type { PersonChatBinding } from '../services/core/runtime-seam/person-draft-settings.js';
import {
  SessionBirthWriteError,
  type RoomSeatBirthWriteContext,
} from '../services/core/runtime-seam/session-birth-write.js';
import type { SessionLocationStore } from '../services/core/runtime-seam/session-location-store.js';
import { primaryOf } from '../services/session/resolution/session-key-registry.js';
import type { RoomSessionPlacePort } from '../services/workspace/room-session-place.js';
import { problemBody } from '@dorkos/http-kit';
import {
  assessPerson,
  PERSON_BAR_CROSS_SITE,
  type PersonBarCopy,
  type PersonRefusal,
} from '../lib/http/person-bar.js';

const PERSON_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'chat folders',
  agent: 'Only a person can choose a chat folder.',
};

/**
 * Preserve the existing person and site checks for all uses of a saved folder.
 *
 * @param facts - The request's facts.
 * @returns The refusal as a problem document, or `null` when a person is asking.
 */
export function assessSessionLocationPerson(facts: RequestFacts): PersonRefusal | null {
  if (facts.headers['sec-fetch-site'] === 'cross-site') {
    const body = problemBody('person_only', { detail: PERSON_BAR_CROSS_SITE });
    return { status: body.status, body };
  }
  return assessPerson(facts, PERSON_BAR);
}

/** The owner key used by the existing saved-location routes. */
export function sessionLocationOwnerId(facts: RequestFacts): string {
  return facts.user?.userId ?? readOwnerAccount()?.id ?? 'local';
}

/** The same response for a missing or differently owned acknowledged chat. */
export const personChatMissing = {
  status: 404 as const,
  body: problemBody('session_not_found', { detail: 'No chat with that id.' }),
};

/** A source or draft rejected before its settings or runtime could be stored. */
export function isPersonChatWriteRefusal(error: unknown): boolean {
  return (
    error instanceof PreparedSettingsWriteError ||
    (error instanceof SessionBirthWriteError &&
      ['context', 'source', 'metadata'].includes(error.reason))
  );
}

type PersonChatRefusal = { status: number; body: Problem };

type PreparedPersonChat =
  | { binding: PersonChatBinding; cwd: string; registeredAgentPath?: never }
  | { binding: PersonChatBinding; registeredAgentPath: string; cwd?: never };

/** Capture the exact source before runtime/model or placement reads can yield. */
export function observePersonChat(store: SessionLocationStore, id: string) {
  const allocation = store.birthAllocation(id);
  const draft = store.draftSource(id);
  if ((!allocation || allocation.sourceKind === 'internal') && !draft) return;
  return { allocation, draft };
}

/**
 * The pending room seat a person opens with an ordinary send or settings
 * change, checked with the same person bars as a person-chat birth.
 *
 * @param id - The chat the request names.
 * @param facts - The request's facts.
 * @param place - The room binding port, which alone knows a seat's pending birth.
 * @returns Nothing when the chat is no pending seat; `refused` when the caller
 *   is not a person, which the route answers as a missing chat; else the seat's
 *   source for the first write.
 */
export function observePersonRoomSeat(
  id: string,
  facts: RequestFacts,
  place: RoomSessionPlacePort | undefined
): RoomSeatBirthWriteContext | 'refused' | undefined {
  const seat = place?.pendingSeatBirth?.(id);
  if (!seat) return;
  if (assessSessionLocationPerson(facts) || !clearsTheAgentBar(facts)) return 'refused';
  return { ...seat, delivery: 'person-http' };
}

/** Revalidate an observed source for either ordinary settings or ordinary first send. */
export async function preparePersonChat(
  store: SessionLocationStore,
  id: string,
  facts: RequestFacts,
  source: NonNullable<ReturnType<typeof observePersonChat>>,
  meshCore: Pick<MeshCore, 'getProjectPath'> | undefined,
  requestedCwd?: string
): Promise<PreparedPersonChat | { refusal: PersonChatRefusal }> {
  const refusal = assessSessionLocationPerson(facts);
  if (refusal) return { refusal };
  const { allocation, draft } = source;
  const ownerId = sessionLocationOwnerId(facts);
  if (
    primaryOf(id) !== id ||
    (allocation && draft) ||
    (allocation && allocation.sourceKind === 'internal')
  )
    return { refusal: personChatMissing };
  const owned = allocation ?? draft;
  if (!owned || owned.ownerId !== ownerId) return { refusal: personChatMissing };
  if (owned.sourceKind === 'person-agent') {
    const registeredAgentId = owned.registeredAgentId;
    const recordedPath = draft?.sourcePath ?? allocation?.recordedRegisteredPath;
    if (
      !registeredAgentId ||
      !recordedPath ||
      meshCore?.getProjectPath(registeredAgentId) !== recordedPath
    )
      return { refusal: personChatMissing };
    const agent = store.registeredAgent(registeredAgentId);
    if (!agent || agent.projectPath !== recordedPath) return { refusal: personChatMissing };
    if (draft) {
      if (draft.sourceCreatedAt !== agent.registeredAt) return { refusal: personChatMissing };
      return {
        binding: { draft: { ...draft, sourceKind: 'person-agent', registeredAgentId } },
        registeredAgentPath: recordedPath,
      };
    }
    if (!allocation) return { refusal: personChatMissing };
    return {
      binding: {
        birth: {
          kind: 'person-agent',
          sessionId: id,
          ownerId,
          registeredAgentId,
          recordedRegisteredPath: recordedPath,
          sourceCreatedAt: agent.registeredAt,
          allocationCreatedAt: allocation.createdAt,
        },
      },
      registeredAgentPath: recordedPath,
    };
  }
  if (!owned.locationId) return { refusal: personChatMissing };
  const location = store.owned(owned.locationId, ownerId);
  if (!location) return { refusal: personChatMissing };
  try {
    if (
      (await validateBoundaryOrDorkHome(location.cwd)) !== location.cwd ||
      (requestedCwd && (await validateBoundaryOrDorkHome(requestedCwd)) !== location.cwd)
    )
      return { refusal: personChatMissing };
  } catch (error) {
    if (error instanceof BoundaryError) {
      // A fixed sentence: the boundary's own message can name the path.
      const body =
        error.code === 'NULL_BYTE'
          ? problemBody('invalid_request', {
              detail: 'That path has a character paths can’t hold.',
            })
          : problemBody('outside_boundary', {
              detail: 'Pick a folder inside the ones DorkOS may use.',
            });
      return { refusal: { status: body.status, body } };
    }
    throw error;
  }
  if (draft) {
    if (draft.sourcePath !== location.cwd || draft.sourceCreatedAt !== location.createdAt)
      return { refusal: personChatMissing };
    return {
      binding: { draft: { ...draft, sourceKind: 'person-location', locationId: location.id } },
      cwd: location.cwd,
    };
  }
  if (!allocation) return { refusal: personChatMissing };
  return {
    binding: {
      birth: {
        kind: 'person-location',
        sessionId: id,
        ownerId,
        locationId: location.id,
        cwd: location.cwd,
        sourceCreatedAt: location.createdAt,
        allocationCreatedAt: allocation.createdAt,
      },
    },
    cwd: location.cwd,
  };
}
