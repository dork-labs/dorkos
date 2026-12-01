/**
 * How the profile and read-state doors refuse over HTTP once the capability
 * mount serves them (DOR-4978): the hand routes' problem codes and sentences,
 * kept. A capability throws a `CapabilityToolError` whose problem comes from a
 * fixed table (`routes/capability-refusals.ts`);
 * {@link PERSON_DOOR_TOOL_REFUSALS} is this folder's part of it, and the doors
 * throw only these sentences.
 *
 * The room store's own refusals keep their words too: the handlers turn the
 * few the store can throw here into these codes, with the store's sentence.
 *
 * @module services/identity/doors/person-door-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';

/** What the profile was being changed in, for the refusal's sentence. */
export type ProfileSubject = 'name' | 'photo' | 'identity';

/** Every sentence the doors refuse with, as the hand routes said it. */
export const PERSON_DOOR_SENTENCES = {
  /** `routes/profile.ts` refused an agent with one per subject. */
  notAPerson: (subject: ProfileSubject) => `Only a person can change a profile ${subject}.`,
  /** And a second person, for the name and an identity. */
  notTheOwner: (subject: ProfileSubject) =>
    `Only the person who owns this install can change this ${subject}.`,
  /** `routes/profile.ts`'s store refusals. */
  photoIdInvalid: 'That is not a usable identity id.',
  photoStoreFailed: 'Couldn’t store that photo. Try again.',
  /** `AuthorRegistry.linkToOwner` and `unlinkFromOwner`, as `sendRoomError` sent them. */
  identityNotFound: 'No such author',
  identityNotExternal: 'Only an account on another platform can be linked to you',
  /** `routes/read-cursors.ts`. */
  peopleOnly: 'Only people have read state.',
  roomThread: 'Mark a thread read from the mini app showing it.',
  /** `RoomService.setReadCursor`, as `sendRoomError` sent them. */
  noSuchRoom: 'No such room',
  notAMember: 'Not a member of this room',
} as const;

/** One refusal: its problem code, its fixed sentence and any others it may say. */
interface PersonDoorRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
  readonly alsoSays?: readonly string[];
}

/** The doors' tool codes, each with the hand route's problem code and sentence. */
export const PERSON_DOOR_TOOL_REFUSALS: Readonly<Record<string, PersonDoorRefusal>> = {
  PROFILE_NOT_A_PERSON: {
    code: 'operator_only',
    detail: PERSON_DOOR_SENTENCES.notAPerson('name'),
    alsoSays: [
      PERSON_DOOR_SENTENCES.notAPerson('photo'),
      PERSON_DOOR_SENTENCES.notAPerson('identity'),
    ],
  },
  PROFILE_NOT_THE_OWNER: {
    code: 'operator_only',
    detail: PERSON_DOOR_SENTENCES.notTheOwner('name'),
    alsoSays: [PERSON_DOOR_SENTENCES.notTheOwner('identity')],
  },
  PROFILE_PHOTO_ID_INVALID: {
    code: 'invalid_request',
    detail: PERSON_DOOR_SENTENCES.photoIdInvalid,
  },
  PROFILE_PHOTO_STORE_FAILED: {
    code: 'internal_error',
    detail: PERSON_DOOR_SENTENCES.photoStoreFailed,
  },
  PROFILE_IDENTITY_NOT_FOUND: {
    code: 'not_found',
    detail: PERSON_DOOR_SENTENCES.identityNotFound,
  },
  PROFILE_IDENTITY_NOT_EXTERNAL: {
    code: 'identity_not_external',
    detail: PERSON_DOOR_SENTENCES.identityNotExternal,
  },
  READ_STATE_PEOPLE_ONLY: { code: 'person_only', detail: PERSON_DOOR_SENTENCES.peopleOnly },
  READ_STATE_ROOM_THREAD: { code: 'invalid_request', detail: PERSON_DOOR_SENTENCES.roomThread },
  READ_STATE_NO_SUCH_ROOM: { code: 'room_not_found', detail: PERSON_DOOR_SENTENCES.noSuchRoom },
  READ_STATE_NOT_A_MEMBER: { code: 'not_found', detail: PERSON_DOOR_SENTENCES.notAMember },
};

/**
 * The rooms store's refusal code on a thrown value, read off the value rather
 * than its class so this folder imports nothing from the rooms domain. The
 * store throws its `RoomError`s with a `code`; anything else answers
 * `undefined` and is rethrown as a fault.
 *
 * @param err - What the store threw.
 */
export function roomRefusalCode(err: unknown): string | undefined {
  if (!(err instanceof Error)) return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}
