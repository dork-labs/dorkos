/**
 * The person's profile writes, as the capabilities the mount serves (DOR-4978):
 * their name (`PATCH /api/profile`), removing their photo
 * (`DELETE /api/profile/avatar`), and claiming or releasing an identity on
 * another platform as theirs (`POST`/`DELETE /api/profile/identities/{authorId}`).
 * Uploading and serving a photo stay hand routes (`routes/profile.ts`): bytes.
 *
 * ## Whose profile: the room author, then the hand routes' rules
 *
 * Each write acts on the caller's room author (`context.roomAuthor`), the one
 * the room routes resolve, worked out by the mount (ADR 261125-114705,
 * amendment 13). It is read first, before the body, as the hand routes read it.
 * A caller the ladder refuses (a token that doesn't verify, a write with no
 * session once an owner exists) gets the room routes' answer from the mount.
 * Past it, the hand routes' own rules, in their order and words: an agent is
 * refused `operator_only`; the name and the identities also refuse a second
 * person, so only the install's owner changes them. On any door but the
 * capability's own REST path there is no author, and the call is refused.
 *
 * The body is described as it arrives and read by the shared schema inside the
 * handler, after those checks, so a refused caller hears nothing about its
 * body and a person's bad body answers the hand route's own `400`.
 *
 * ## Two records, one write
 *
 * A photo lands on the roster's author row and on the account's `user.image`;
 * a name on the account's `user.name` and `config.profile.displayName`. The
 * router builds those writes and the owner test (`profileDoorDeps` in
 * `routes/profile.ts`), so the upload and these doors share one copy.
 *
 * ## Network
 *
 * A network sign-in changed its own profile on the hand routes, so each declares
 * `handler-rules` with no rule of its own
 * (`http/hand-routes/network-reach.baseline.json`). No MCP surface.
 *
 * @module services/identity/doors/profile-capabilities
 */
import { z } from 'zod';
import {
  ProfileUpdateRequestSchema,
  ProfileUpdateResponseSchema,
} from '@dorkos/shared/team-schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
  type RoomAuthor,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import { InvalidAvatarIdError } from '../avatar-store.js';
import {
  PERSON_DOOR_SENTENCES,
  roomRefusalCode,
  type ProfileSubject,
} from './person-door-refusals.js';

/**
 * What the profile doors do, as the profile router builds it
 * (`profileDoorDeps` in `routes/profile.ts`): every owner test and every write
 * to the account and the roster lives there, beside the photo upload that
 * shares them, so these doors hold none of their own.
 */
export interface ProfileDoorDeps {
  /** Whether this author is the person who owns this install (the `'local'` author with no account). */
  readonly ownsInstall: (authorId: string) => boolean;
  /**
   * Save the name: the account's `user.name` when an account exists, then
   * `config.profile.displayName` stamped as the person's own (DOR-1022).
   */
  readonly saveName: (displayName: string) => void;
  /**
   * Remove this author's photo from the store and from both records; throws
   * the store's `InvalidAvatarIdError` for an unusable id.
   */
  readonly removePhoto: (authorId: string) => Promise<void>;
  /** Claim an outside account as the owner's; throws the rooms store's refusals. */
  readonly linkIdentity: (authorId: string) => void;
  /** Release that claim; throws the rooms store's refusals. */
  readonly unlinkIdentity: (authorId: string) => void;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The person's profile writes, on `/api/profile` (DOR-4978). */
    profileDoorDeps?: ProfileDoorDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function profileDepsOf(deps: CapabilityDeps): ProfileDoorDeps {
  if (!deps.profileDoorDeps) throw new Error('The profile is unavailable.');
  return deps.profileDoorDeps;
}

/**
 * The caller's room author when it is a person, or the refusal anyone else
 * gets. With no author (any door but the REST path) nothing runs; a refusal
 * from resolving it is the mount's to answer.
 *
 * @param context - Who calls, as the mount worked it out.
 * @param subject - What they were changing, for the refusal.
 */
function personAuthorOf(context: CapabilityHandlerContext, subject: ProfileSubject): RoomAuthor {
  if (!context.roomAuthor) {
    throw new CapabilityToolError({
      code: 'NOT_ON_THIS_SURFACE',
      error: 'Change a profile from the app, not through this door.',
    });
  }
  const author = context.roomAuthor();
  if (author.kind !== 'human') {
    throw new CapabilityToolError({
      code: 'PROFILE_NOT_A_PERSON',
      error: PERSON_DOOR_SENTENCES.notAPerson(subject),
    });
  }
  return author;
}

/**
 * {@link personAuthorOf}, narrowed to the install's owner: a second person
 * saving a name would rewrite the owner's, and claiming an identity would
 * silence notifications meant for the owner.
 *
 * @param deps - The doors' deps.
 * @param context - Who calls.
 * @param subject - What they were changing, for the refusal.
 */
function ownerAuthorOf(
  deps: ProfileDoorDeps,
  context: CapabilityHandlerContext,
  subject: ProfileSubject
): RoomAuthor {
  const author = personAuthorOf(context, subject);
  if (!deps.ownsInstall(author.id)) {
    throw new CapabilityToolError({
      code: 'PROFILE_NOT_THE_OWNER',
      error: PERSON_DOOR_SENTENCES.notTheOwner(subject),
    });
  }
  return author;
}

/**
 * Claim or release an identity, answering the registry's two refusals in its
 * own words, as the hand route's room mapping did.
 *
 * @param write - The registry call.
 */
function identityWrite(write: () => unknown): void {
  try {
    write();
  } catch (err) {
    if (roomRefusalCode(err) === 'MEMBER_NOT_FOUND') {
      throw new CapabilityToolError({
        code: 'PROFILE_IDENTITY_NOT_FOUND',
        error: PERSON_DOOR_SENTENCES.identityNotFound,
      });
    }
    if (roomRefusalCode(err) === 'IDENTITY_NOT_EXTERNAL') {
      throw new CapabilityToolError({
        code: 'PROFILE_IDENTITY_NOT_EXTERNAL',
        error: PERSON_DOOR_SENTENCES.identityNotExternal,
      });
    }
    throw err;
  }
}

/** The body's one field, as it arrives; `ProfileUpdateRequestSchema` reads it. */
const DISPLAY_NAME = z
  .unknown()
  .optional()
  .describe('What every surface should call the person. Trimmed, 1 to 80 characters.');

/** The identity's path segment. */
const AUTHOR_ID = z.string().describe('The author id of the account on another platform.');

/** What each door refuses beyond the mount's own answers. */
const OWNER_REFUSALS = {
  403: { description: '`operator_only`: only the person who owns this install may.' },
} as const;

/** `profile.update`: what the person wants to be called. */
export const updateProfileCapability = defineCapability({
  id: 'profile.update',
  title: 'Change your name',
  description:
    'Set what every surface calls the person: the account name and the stored profile name, ' +
    'marked as written by the person. The body is `{ "displayName": "…" }`. Only the person ' +
    'who owns this install: an agent is refused.',
  tier: 'act',
  area: null,
  areaNote: 'the person’s own name, which an agent is refused',
  input: z.object({ displayName: DISPLAY_NAME }).catchall(z.unknown()),
  output: ProfileUpdateResponseSchema,
  surfaces: { http: { method: 'patch', path: '/api/profile' } },
  network: 'handler-rules',
  httpErrors: {
    400: { description: '`invalid_request`: the name is missing, empty or too long.' },
    ...OWNER_REFUSALS,
  },
  invoke: async (deps, input, context) => {
    const doors = profileDepsOf(deps);
    ownerAuthorOf(doors, context, 'name');
    const { displayName } = ProfileUpdateRequestSchema.parse(input);
    doors.saveName(displayName);
    return { displayName };
  },
});

/** `profile.remove_photo`: take the person's photo off both records. */
export const removeProfilePhotoCapability = defineCapability({
  id: 'profile.remove_photo',
  title: 'Remove your photo',
  description:
    'Remove the person’s profile photo from the store, the roster and their account. Answers ' +
    'with no body. Only a person: an agent is refused.',
  tier: 'act',
  area: null,
  areaNote: 'the person’s own photo, which an agent is refused',
  input: z.object({}).catchall(z.unknown()),
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  surfaces: { http: { method: 'delete', path: '/api/profile/avatar', success: 204 } },
  network: 'handler-rules',
  httpErrors: { 403: { description: '`operator_only`: only a person may.' } },
  invoke: async (deps, _input, context) => {
    const doors = profileDepsOf(deps);
    const author = personAuthorOf(context, 'photo');
    try {
      await doors.removePhoto(author.id);
    } catch (err) {
      if (err instanceof InvalidAvatarIdError) {
        throw new CapabilityToolError({
          code: 'PROFILE_PHOTO_ID_INVALID',
          error: PERSON_DOOR_SENTENCES.photoIdInvalid,
        });
      }
      deps.logger.error('[Profile] DELETE /avatar failed', { err });
      throw new CapabilityToolError({
        code: 'PROFILE_PHOTO_STORE_FAILED',
        error: PERSON_DOOR_SENTENCES.photoStoreFailed,
      });
    }
  },
});

/** `profile.link_identity`: "this account on another platform is me" (DOR-1778). */
export const linkProfileIdentityCapability = defineCapability({
  id: 'profile.link_identity',
  title: 'Claim an identity as yours',
  description:
    'Mark an account on another platform (a Telegram user, say) as the person’s own, so ' +
    'DorkOS treats its messages as theirs. Answers with no body. Only the person who owns ' +
    'this install: an agent is refused.',
  tier: 'act',
  area: null,
  areaNote: 'which outside accounts are the person, which an agent is refused',
  input: z.object({ authorId: AUTHOR_ID }).catchall(z.unknown()),
  output: z.unknown(),
  surfaces: {
    http: { method: 'post', path: '/api/profile/identities/{authorId}', success: 204 },
  },
  network: 'handler-rules',
  httpErrors: {
    400: { description: '`identity_not_external`: only an outside account can be claimed.' },
    ...OWNER_REFUSALS,
    404: { description: '`not_found`: no author has that id.' },
  },
  invoke: async (deps, input, context) => {
    const doors = profileDepsOf(deps);
    ownerAuthorOf(doors, context, 'identity');
    identityWrite(() => doors.linkIdentity(input.authorId));
  },
});

/** `profile.unlink_identity`: take that claim back. */
export const unlinkProfileIdentityCapability = defineCapability({
  id: 'profile.unlink_identity',
  title: 'Release a claimed identity',
  description:
    'Take back a claim that an account on another platform is the person’s own. Answers with ' +
    'no body, also for one never claimed. Only the person who owns this install: an agent is ' +
    'refused.',
  tier: 'act',
  area: null,
  areaNote: 'which outside accounts are the person, which an agent is refused',
  input: z.object({ authorId: AUTHOR_ID }).catchall(z.unknown()),
  output: z.unknown(),
  surfaces: {
    http: { method: 'delete', path: '/api/profile/identities/{authorId}', success: 204 },
  },
  network: 'handler-rules',
  httpErrors: { ...OWNER_REFUSALS, 404: { description: '`not_found`: no author has that id.' } },
  invoke: async (deps, input, context) => {
    const doors = profileDepsOf(deps);
    ownerAuthorOf(doors, context, 'identity');
    identityWrite(() => doors.unlinkIdentity(input.authorId));
  },
});

/** The person's profile writes, served on `/api/profile` by the mount. */
export const profileDoorDomain: CapabilityDomain = {
  name: 'profile',
  assertDeps: profileDepsOf,
  capabilities: [
    updateProfileCapability,
    removeProfilePhotoCapability,
    linkProfileIdentityCapability,
    unlinkProfileIdentityCapability,
  ],
};
