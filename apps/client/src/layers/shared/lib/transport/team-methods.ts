/**
 * Team roster Transport methods (spec `identity-consistency` §W2.2, spec
 * `profile-unification` §3.2), through the generated API client (DOR-5473).
 *
 * Two reads and no writes — the roster is read-only by decision (ADR
 * 260806-222535), so this factory has no write counterpart to grow into.
 *
 * @module shared/lib/transport/team-methods
 */
import type { MemberRoomsResponse, TeamRosterResponse } from '@dorkos/shared/team-schemas';
import { createTransportApiClient } from './api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';

/** Create the team-roster methods bound to a base URL. */
export function createTeamMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getTeamRoster(): Promise<TeamRosterResponse> {
      // The roster comes in pages, in its own order (DOR-4982); the page shows it
      // whole. `warnings` goes back as the server sent it: a degraded read is a
      // 200 the page renders a banner for, not an error the caller has to
      // reconstruct from a missing field.
      type Page = TeamRosterResponse & { nextCursor: string | null };
      // A capability's answer types a person's-yes wait beside the page; a read never waits.
      const read = async (cursor?: string) =>
        (await api.call('team.list', {
          query: { limit: LIST_PAGE_LIMIT, ...(cursor && { cursor }) },
        })) as Page;
      const { first, rows } = await readAllPages(read, (page) => page.members, '/team');
      return { members: rows, ...(first.warnings && { warnings: first.warnings }) };
    },

    async listMemberRooms(memberId: string): Promise<MemberRoomsResponse> {
      // The client encodes the id: a roster id is opaque, and "today's ids
      // happen to be URL-safe" is not a thing a client gets to assume about an
      // id it was handed. A read on the capability mount (DOR-4978), which never
      // waits on an approval.
      return (await api.call('team.member_rooms', { path: { memberId } })) as MemberRoomsResponse;
    },
  };
}
