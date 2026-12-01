/**
 * The operator's own profile — Transport methods (spec `identity-consistency`
 * §W3.3, §W3.5).
 *
 * Its own module rather than more surface on `team-methods.ts`: the roster is
 * read-only by decision (ADR 260806-222535) and says so in its own doc, so the
 * writes that edit the person reading it belong beside each other somewhere
 * else. The JSON calls go through the generated API client (DOR-5473).
 *
 * @module shared/lib/transport/profile-methods
 */
import type { ProfileAvatarResponse, ProfileUpdateResponse } from '@dorkos/shared/team-schemas';
import { createTransportApiClient } from './api-client';
import { fetchJSON } from './http-client';

/** The multipart field the avatar route reads. Wrong name, and the route answers `avatar_missing`. */
const AVATAR_FIELD = 'avatar';

/** Create the profile-write methods bound to a base URL. */
export function createProfileMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // A capability on the mount (DOR-4978) with no permission area, so it never waits on an
    // approval: the answer is the saved name.
    async updateProfile(displayName: string): Promise<ProfileUpdateResponse> {
      return (await api.call('profile.update', { body: { displayName } })) as ProfileUpdateResponse;
    },

    // Stays hand-written: uploads a multipart body (DOR-5473).
    uploadProfileAvatar(file: Blob, filename: string): Promise<ProfileAvatarResponse> {
      const body = new FormData();
      body.append(AVATAR_FIELD, file, filename);
      // No Content-Type here: `fetchJSON` leaves a FormData body untyped so
      // `fetch` writes `multipart/form-data; boundary=…` itself. Under a JSON
      // header the parser finds no boundary and answers `malformed_request`.
      return fetchJSON<ProfileAvatarResponse>(baseUrl, '/profile/avatar', {
        method: 'POST',
        body,
      });
    },

    /** The route answers 204, so there is no body to read back. */
    async deleteProfileAvatar(): Promise<void> {
      await api.call('profile.remove_photo', {});
    },

    /** Both directions answer 204; the roster is what the caller re-reads. */
    async setIdentityLinkedToMe(memberId: string, linked: boolean): Promise<void> {
      const path = { authorId: memberId };
      await (linked
        ? api.call('profile.link_identity', { path })
        : api.call('profile.unlink_identity', { path }));
    },
  };
}
