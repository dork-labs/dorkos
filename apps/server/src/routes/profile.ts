/**
 * The operator's own photo, uploaded and served (spec `identity-consistency`
 * §W3.5, ADR 260806-222546). The profile's other writes (the name, removing the
 * photo, claiming an identity) are capabilities on the mount
 * (`services/identity/doors/profile-capabilities.ts`, DOR-4978); these two stay
 * hand routes because they carry bytes.
 *
 * Thin by the route rule, and thin in a specific way: **it never touches a
 * path**. Bytes go to an {@link AvatarStore}, a URL comes back, and that URL is
 * written to both identity records verbatim (`writeImageUrl`). Swap
 * the store for one backed by a bucket and this file does not change — which is
 * the point of the seam and the thing `profile-avatar.test.ts` asserts rather
 * than assumes.
 *
 * @module routes/profile
 */
import { Readable } from 'node:stream';
import { Hono, type Context } from 'hono';
import type { ProfileAvatarResponse } from '@dorkos/shared/team-schemas';
import { logError, logger } from '../lib/logger.js';
import { discardStream } from '../lib/route-utils.js';
import type { AuthorRecord } from '../services/rooms/author-registry.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem } from '@dorkos/http-kit';
import { honoRequestFacts, type RequestFacts } from '../http/request-facts.js';
import { readQuery } from '../http/request-query.js';
import { parseUploads, UploadLimitError, type UploadedFile } from '../http/uploads.js';
import { sendRoomError } from './room-error-response.js';
import { callerAccessOf, type CallerAccess } from './caller-access.js';
import {
  InvalidAvatarIdError,
  MAX_AVATAR_BYTES,
  isAvatarContentType,
  sniffAvatarContentType,
  type AvatarStore,
} from '../services/identity/avatar-store.js';
import type { ProfileDoorDeps } from '../services/identity/doors/profile-capabilities.js';
import type { AuthorRegistry } from '../services/rooms/author-registry.js';
import type { DisplayNameSource } from '@dorkos/shared/config-schema';
import { OPERATOR_SAVE_SOURCE } from '../services/identity/display-name-provenance.js';
import { uploadRefusalProblem } from '../http/problems/upload-refusal.js';

/** What the profile needs, for this router and the profile doors alike. Every seam is injected. */
export interface ProfileRouterDeps {
  /** Where photos live. The route knows nothing else about storage. */
  avatars: AvatarStore;
  /**
   * Who this request is — `resolveCaller`, the same answer the room routes get.
   * An agent resolves to itself here, which is exactly how it gets refused.
   *
   * It THROWS a `RoomError` for a caller presenting an agent token the machine
   * could not verify (DOR-1361), which `operatorOrRefuse` answers through the
   * rooms domain's own status table so the 401 reads the same here as on a room
   * route. Still injected rather than imported, because what this router must
   * not reach for is the room SERVICE — resolving a caller mints author rows.
   */
  caller: (
    request: Pick<RequestFacts, 'headers' | 'agentIdentity' | 'user'>,
    access: CallerAccess
  ) => AuthorRecord;
  /**
   * The rooms domain's author registry: the render cache every surface reads,
   * the one question that decides whether the account record is this author's
   * to write, and the claimed identities.
   */
  authors: Pick<AuthorRegistry, 'setImageUrl' | 'isOwner' | 'linkToOwner' | 'unlinkFromOwner'>;
  /** The account that owns this install, or `null` when nobody has registered. */
  ownerAccount: () => { id: string } | null;
  /** Write Better Auth's `user.image`, so the account record agrees with the roster. */
  setAccountImage: (userId: string, imageUrl: string | null) => void;
  /** Write Better Auth's `user.name`, the first rung of the roster's name. */
  setAccountName: (userId: string, name: string) => void;
  /**
   * Write `config.profile.displayName` and who wrote it, in one write
   * (DOR-1022). The doors always pass `OPERATOR_SAVE_SOURCE`.
   */
  setProfileDisplayName: (displayName: string, source: DisplayNameSource) => void;
}

/** The writers and the owner test the photo, the name and the identities share. */
type ProfileWriters = Omit<ProfileRouterDeps, 'caller' | 'avatars'>;

/**
 * Point both identity records at the same URL, or at nothing. The account
 * record first, so a failure between the two leaves the roster row, the one a
 * person sees; and `user.image` only when this author is the owner, so a
 * second person could never change the owner's account photo.
 */
function writeImageUrl(deps: ProfileWriters, authorId: string, imageUrl: string | null): void {
  const owner = deps.ownerAccount();
  // No account means no `user` row to keep in step, a supported state.
  if (owner && deps.authors.isOwner(authorId, owner.id)) deps.setAccountImage(owner.id, imageUrl);
  deps.authors.setImageUrl(authorId, imageUrl);
}

/**
 * The profile doors' deps (`services/identity/doors/profile-capabilities.ts`),
 * built from the router's: the owner test and every write live here, beside
 * the upload that shares them. Boot hands the result to the mount.
 *
 * @param deps - The profile's seams; the doors use only the photo store's delete.
 */
export function profileDoorDeps(
  deps: ProfileWriters & { avatars: Pick<AvatarStore, 'delete'> }
): ProfileDoorDeps {
  // `null` is a real answer: with no account the `'local'` author IS the owner.
  const ownerId = () => deps.ownerAccount()?.id ?? null;
  return {
    ownsInstall: (authorId) => deps.authors.isOwner(authorId, ownerId()),
    saveName: (displayName) => {
      const owner = ownerId();
      if (owner) deps.setAccountName(owner, displayName);
      // Unconditional, even for the same name: re-saving it is how a person
      // dismisses a "Suggested by DorkBot" note (DOR-1022).
      deps.setProfileDisplayName(displayName, OPERATOR_SAVE_SOURCE);
    },
    removePhoto: async (authorId) => {
      await deps.avatars.delete(authorId);
      writeImageUrl(deps, authorId, null);
    },
    linkIdentity: (authorId) => {
      deps.authors.linkToOwner(authorId, ownerId());
    },
    unlinkIdentity: (authorId) => {
      deps.authors.unlinkFromOwner(authorId);
    },
  };
}

/**
 * The multipart parser's options for exactly one photo.
 *
 * **Dedicated rather than reused.** `routes/uploads.ts` builds its options from
 * the user's upload config and writes into a session's working directory; both
 * are wrong for a photo, which is per-install, permanent, and capped by a rule
 * nobody may raise from `config.json`.
 *
 * Memory storage, because the bytes have to be sniffed before anything decides
 * where they go — and `limits.fileSize` refuses an oversized upload while it is
 * still being read, so nothing over the cap is ever held or written. A file of
 * exactly `MAX_AVATAR_BYTES` fits: `parseUploads` corrects for busboy's own
 * off-by-one, as multer did, so the cap is exactly the `≤ 2 MB` the spec and
 * error message both promise.
 */
const AVATAR_UPLOAD = {
  field: 'avatar',
  maxCount: 1,
  limits: { fileSize: MAX_AVATAR_BYTES, files: 1 },
} as const;

/** The form field the photo arrives in. */
const AVATAR_FIELD = AVATAR_UPLOAD.field;

/** Who is asking, or the answer they get instead. */
type CallerOrRefusal = { caller: AuthorRecord } | { refusal: Response };

/**
 * Create the profile router.
 *
 * @param deps - The avatar store, the caller resolver, and the two records a
 *   photo lands in.
 * @returns The Hono routes serving `POST /api/profile/avatar` and
 *   `GET /api/profile/avatar/:id`.
 */
export function createProfileRouter(deps: ProfileRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  /**
   * The operator, or the refusal an agent gets.
   *
   * Two refusals for two different facts: 401 for a caller whose agent token
   * this machine could not verify — a credential problem, and a working token is
   * what would change the answer — and 403 for an agent that IS named, which no
   * credential fixes because a profile is a person's.
   *
   * @param c - The request, for the raw agent header and whatever the caller
   *   presented.
   * @param subject - What the agent was trying to change, so the refusal names
   *   the thing it refused rather than the route it arrived at.
   */
  function operatorOrRefuse(c: Context<ApiEnv>, subject: string): CallerOrRefusal {
    let caller: AuthorRecord;
    try {
      caller = deps.caller(honoRequestFacts(c), callerAccessOf(c.req.method));
    } catch (err) {
      // The rooms domain's own mapping, shared rather than mirrored, exactly as
      // the room routes share it: a refusal that reads one way on a room
      // route and another here would be two answers to one question. No
      // caller was resolved, so nobody is the owner asking.
      return { refusal: sendRoomError(c, err, 'profile caller', () => false) };
    }
    if (caller.kind !== 'human') {
      const detail = `Only a person can change a profile ${subject}.`;
      return { refusal: problem(c, 'operator_only', { detail }) };
    }
    return { caller };
  }

  // POST /avatar — replace the operator's photo.
  router.post('/avatar', async (c) => {
    // Resolved BEFORE the body is parsed: an agent's upload is refused without
    // its bytes ever being read.
    const operator = operatorOrRefuse(c, 'photo');
    if ('refusal' in operator) return operator.refusal;

    let file: UploadedFile | undefined;
    try {
      [file] = await parseUploads(c, AVATAR_UPLOAD);
    } catch (err) {
      return uploadRefusal(c, err);
    }
    if (!file?.buffer) {
      return problem(c, 'avatar_missing', {
        detail: `Attach the image as the '${AVATAR_FIELD}' field.`,
      });
    }

    // The bytes decide, never the filename or the Content-Type the client
    // claimed — both are written by whoever is uploading. And a photo's
    // accepted set is narrower than everything the sniffer can name: a GIF is
    // a room attachment, not an avatar (see `AVATAR_CONTENT_TYPES`).
    const sniffed = sniffAvatarContentType(file.buffer);
    const contentType = isAvatarContentType(sniffed) ? sniffed : null;
    if (!contentType) {
      return problem(c, 'avatar_type_unsupported', {
        detail: 'That file is not a PNG, JPEG, or WebP image.',
      });
    }

    try {
      const { url } = await deps.avatars.put(operator.caller.id, file.buffer, contentType);
      writeImageUrl(deps, operator.caller.id, url);
      return c.json({ imageUrl: url } satisfies ProfileAvatarResponse);
    } catch (storeErr) {
      return storeRefusal(c, storeErr, 'POST /avatar');
    }
  });

  // GET /avatar/:id — serve one. `put()` always writes the SAME path
  // (`<id>.<ext>`), so the path alone proves nothing about which bytes are
  // behind it today — a stale `?v=` sitting in a browser cache would otherwise
  // be handed `immutable` for content it no longer names. The route reads the
  // query itself and answers the one question that makes `immutable` true:
  // does `?v=` name the id's CURRENT etag? On a match the requester already
  // named these exact bytes, so nothing about a future replacement can make
  // this response wrong — that request will carry a new `?v=`, a different
  // URL, cached separately. On a mismatch or an absent `?v=` (a raw
  // `/avatar/:id` fetch, or one that outlived a replacement), caching still
  // has to `must-revalidate`, because the path can legitimately start serving
  // different bytes tomorrow.
  router.get('/avatar/:id', async (c) => {
    let stored;
    try {
      stored = await deps.avatars.get(c.req.param('id'));
    } catch (err) {
      return storeRefusal(c, err, 'GET /avatar/:id');
    }
    if (!stored) {
      return problem(c, 'not_found', { detail: 'No photo for that identity.' });
    }

    c.header('Content-Type', stored.contentType);
    // An image served from a URL a person can influence is exactly where a
    // sniffing browser turns a photo into a document.
    c.header('X-Content-Type-Options', 'nosniff');
    // Defense-in-depth alongside `private` above: no origin other than this
    // install's own should be able to embed somebody's photo even if it
    // guessed the id.
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    c.header('Content-Disposition', 'inline');
    c.header('ETag', stored.etag);
    const requestedVersion = readQuery(c).v;
    const namesCurrentBytes =
      typeof requestedVersion === 'string' && `"${requestedVersion}"` === stored.etag;
    c.header(
      'Cache-Control',
      namesCurrentBytes
        ? 'private, max-age=31536000, immutable'
        : 'private, max-age=0, must-revalidate'
    );

    if (c.req.header('if-none-match') === stored.etag) {
      // Programmed against the PORT, not against today's one implementation of
      // it: `StoredAvatar.stream` is documented as "a local store opens a file;
      // a remote one opens a response", and a lazily-opened stream abandoned
      // with no `error` listener faults at the process rather than at the
      // request (see `discardStream`). `LocalAvatarStore` happens to hand back
      // bytes already in memory today (DOR-1830), which makes this free.
      discardStream(stored.stream);
      return c.body(null, 304);
    }
    // A HEAD sends no body, so its stream is let go the same way.
    if (c.req.method === 'HEAD') {
      discardStream(stored.stream);
      return c.body(null);
    }

    return c.body(webStreamOf(stored.stream));
  });

  return router;
}

/** Turn a parser refusal into the answer the person who uploaded should see. */
function uploadRefusal(c: Context<ApiEnv>, err: unknown): Response {
  if (err instanceof UploadLimitError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const megabytes = MAX_AVATAR_BYTES / 1024 / 1024;
      return uploadRefusalProblem(c, err, {
        tooLargeDetail: `That image is larger than ${megabytes} MB.`,
      });
    }
    return problem(c, 'malformed_request', { detail: `Send one image as '${AVATAR_FIELD}'.` });
  }
  logger.error('[Profile] avatar upload failed', logError(err));
  return problem(c, 'malformed_request', { detail: 'That upload could not be read.' });
}

/** Turn a store failure into a status. An unusable id is the caller's fault. */
function storeRefusal(c: Context<ApiEnv>, err: unknown, where: string): Response {
  if (err instanceof InvalidAvatarIdError) {
    return problem(c, 'invalid_request', { detail: 'That is not a usable identity id.' });
  }
  logger.error(`[Profile] ${where} failed`, logError(err));
  return problem(c, 'internal_error', { detail: 'Couldn’t store that photo. Try again.' });
}

/**
 * A stored photo's bytes as the response body. A read that fails is logged and
 * ends the response; its headers have gone out by then.
 */
function webStreamOf(stream: Readable): ReadableStream<Uint8Array> {
  stream.on('error', (streamErr) => {
    logger.error('[Profile] avatar stream failed', logError(streamErr));
  });
  return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
}
