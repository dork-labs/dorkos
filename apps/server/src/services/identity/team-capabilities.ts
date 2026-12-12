/**
 * The team roster, one read of every identity on this install (ADR
 * 260806-222535), as capabilities the mount serves on the paths the app always
 * used (DOR-4978): `team.list`, `GET /api/team`, a page at a time (DOR-4982),
 * and `team.member_rooms`, `GET /api/team/{memberId}/rooms`.
 *
 * The roster's hand route asked nobody who was calling, so an agent and a key
 * read the roster as before, now also through `dorkos call`, and an agent gets
 * no MCP tool for it. The member's rooms are a person's read: the path takes
 * any member's id, so an agent that could call it would read the title of every
 * direct message the person has, walked around by asking about somebody else.
 * An agent is refused `person_only`, from the mount's yes/no fact
 * (`context.request.notAnAgentCaller`), never a header.
 *
 * The roster is built on the computer side and wired in at boot
 * ({@link setTeamRosterReader}), with each agent's computer placement already
 * on it. Each source degrades on its own into `warnings`, which rides every
 * page; only the answer itself failing is a `500`. The member's rooms are
 * wired in beside it ({@link setTeamMemberRoomsReader}).
 *
 * @module services/identity/team-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import type { ProblemCode } from '@dorkos/shared/problem';
import {
  MemberRoomsResponseSchema,
  TeamRosterResponseSchema,
  type MemberRoomsResponse,
  type TeamRosterResponse,
} from '@dorkos/shared/team-schemas';

import { logError, logger } from '../../lib/logger.js';
import { assertPageCursor, keysetPage, listPosition } from '../../lib/paging/keyset-page.js';
import {
  CapabilityToolError,
  defineCapability,
  invalidCursor,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';

/** Reads the whole roster, in its own order: the operator, then people, then agents. */
export type TeamRosterReader = () => Promise<TeamRosterResponse>;

/**
 * Reads the rooms one roster member is in, newest activity first, or `null`
 * for an id this install has never heard of. Throws when the rooms can't be read.
 */
export type TeamMemberRoomsReader = (memberId: string) => MemberRoomsResponse | null;

/** Set by the running server once the roster's sources exist. */
let reader: TeamRosterReader | undefined;
/** Set beside {@link reader}. */
let memberRoomsReader: TeamMemberRoomsReader | undefined;

/**
 * Teach the roster read where to read.
 *
 * @param next - The reader; `undefined` leaves the read answering that it failed.
 */
export function setTeamRosterReader(next: TeamRosterReader | undefined): void {
  reader = next;
}

/**
 * Teach the member rooms read where to read.
 *
 * @param next - The reader; `undefined` leaves the read answering that it failed.
 */
export function setTeamMemberRoomsReader(next: TeamMemberRoomsReader | undefined): void {
  memberRoomsReader = next;
}

/** The sentence a failed roster answers, as the hand route said it. */
const READ_FAILED = 'The team list couldn’t be read.';

/** The member rooms read's sentences, as its hand route said them. */
const MEMBER_ROOMS = {
  personOnly: 'Only people read a profile.',
  notFound: 'No member with that id.',
  failed: 'This member’s rooms couldn’t be read.',
} as const;

/** The team reads' tool codes, with the hand routes' problem codes and sentences. */
export const TEAM_TOOL_REFUSALS: Readonly<
  Record<string, { readonly code: ProblemCode; readonly detail: string }>
> = {
  TEAM_ROSTER_FAILED: { code: 'internal_error', detail: READ_FAILED },
  TEAM_PROFILE_PERSON_ONLY: { code: 'person_only', detail: MEMBER_ROOMS.personOnly },
  TEAM_MEMBER_NOT_FOUND: { code: 'not_found', detail: MEMBER_ROOMS.notFound },
  TEAM_MEMBER_ROOMS_FAILED: { code: 'internal_error', detail: MEMBER_ROOMS.failed },
};

/** The list's name, bound into its cursors. Every reader gets the same roster. */
const LIST = 'team';

/** `team.list`: every identity on this install. */
const teamListCapability = defineCapability({
  id: 'team.list',
  title: 'List every identity on this install',
  description:
    'One read-only aggregation over the `authors` registry (people) and the mesh cache (agents). ' +
    'It writes nothing and mints nothing: every id it returns already existed, which is why there ' +
    'is no POST here (ADR 260806-222535). Exactly one row carries `isSelf: true` — the operator ' +
    'reading it, under their real name rather than the room-scoped `You` — and `person.email` is ' +
    'carried on that row and no other. `ownerId` is derived at read time: the operator on every ' +
    'locally-registered agent, `null` on a system agent and on every person. `agent.recentlyActive` ' +
    'restates `healthStatus === "active"`, which the mesh defines as "seen within the last hour" — ' +
    'it is not a live-turn signal. Degradation follows ADR-0310, and covers EVERY read rather than ' +
    'just the two registries: `authors`, `agents`, `operator` (the account lookup) and `config` each ' +
    'contribute a `warnings[]` entry on failure while the rest still return, so a roster that cannot ' +
    'say your name still lists your agents and this endpoint has no 500 path through its sources. ' +
    '`warnings` is omitted entirely when every source read cleanly — never sent as `[]`. A page ' +
    'at a time, in that order: pass `nextCursor` back as `cursor` for the next page; `warnings` ' +
    'rides every page. A member added or removed while paging can repeat or be missed.',
  tier: 'observe',
  area: null,
  areaNote: 'reading who is on this install, as the app’s team page does',
  input: PageQuerySchema.strict(),
  output: TeamRosterResponseSchema.extend({ nextCursor: nextCursorOutput }),
  httpErrors: {
    500: { description: 'The roster itself could not be assembled (not a per-source failure)' },
  },
  surfaces: { http: { method: 'get', path: '/api/team' } },
  invoke: async (_deps, query) => {
    let roster: TeamRosterResponse;
    try {
      if (!reader) throw new Error('The team roster is not wired.');
      roster = await reader();
    } catch (err) {
      // Every source is caught inside the aggregation; this is the backstop
      // for the answer itself failing.
      logger.error('[Team] roster read failed', logError(err));
      throw new CapabilityToolError({ code: 'TEAM_ROSTER_FAILED', error: READ_FAILED });
    }
    const { members, ...alongside } = roster;
    assertPageCursor(LIST, query.cursor, invalidCursor);
    const page = keysetPage(
      LIST,
      members.map((member, index) => ({ member, index })),
      ({ member, index }) => [listPosition(index), member.id],
      query,
      invalidCursor
    );
    return {
      ...alongside,
      members: page.items.map(({ member }) => member),
      nextCursor: page.nextCursor,
    } satisfies z.infer<typeof TeamRosterResponseSchema> & { nextCursor: string | null };
  },
});

/** `team.member_rooms`: where one roster member can be found, for their profile. */
const teamMemberRoomsCapability = defineCapability({
  id: 'team.member_rooms',
  title: 'List the rooms one roster member is in',
  description:
    'Where a member can be found, for their profile (spec `profile-unification` §3.2). ' +
    '`memberId` is a ROSTER id: for a person their `authors` row id, and for an agent (a system ' +
    'agent included) the mesh manifest ULID. An agent’s own author id is not accepted; the ' +
    'roster never hands one out. Archived rooms are left out, and rooms come back newest ' +
    'activity first, each with its `kind`, `slug` (null on a DM) and `name`. A member who is in ' +
    'no rooms answers an empty list; only an id this install has never heard of is a `404`. A ' +
    'newly registered agent with no author row yet answers the empty list. People only: an ' +
    'agent is refused `person_only`. Changes nothing.',
  tier: 'observe',
  area: null,
  areaNote: 'a person reading a member’s profile, which an agent is refused',
  input: z.object({ memberId: z.string().min(1).describe('The member’s roster id.') }),
  output: MemberRoomsResponseSchema,
  httpErrors: {
    403: { description: '`person_only`: the caller is an agent; a profile is read by people.' },
    404: { description: '`not_found`: no member on this install carries that id.' },
    500: { description: '`internal_error`: the membership read failed.' },
  },
  surfaces: { http: { method: 'get', path: '/api/team/{memberId}/rooms' } },
  invoke: async (_deps, { memberId }, context) => {
    // Absent off HTTP, so it counts as an agent there: only the app reads a profile.
    if (context.request?.notAnAgentCaller !== true) {
      throw new CapabilityToolError({
        code: 'TEAM_PROFILE_PERSON_ONLY',
        error: MEMBER_ROOMS.personOnly,
      });
    }
    let rooms: MemberRoomsResponse | null;
    try {
      if (!memberRoomsReader) throw new Error('The member rooms read is not wired.');
      rooms = memberRoomsReader(memberId);
    } catch (err) {
      // One answer and no sources to trade off: an empty list would be a lie.
      logger.error('[Team] member rooms read failed', logError(err));
      throw new CapabilityToolError({
        code: 'TEAM_MEMBER_ROOMS_FAILED',
        error: MEMBER_ROOMS.failed,
      });
    }
    if (rooms === null) {
      throw new CapabilityToolError({
        code: 'TEAM_MEMBER_NOT_FOUND',
        error: MEMBER_ROOMS.notFound,
      });
    }
    return rooms;
  },
});

/** The roster reads; on every server, as the hand routes were. */
export const teamDomain: CapabilityDomain = {
  name: 'team',
  capabilities: [teamListCapability, teamMemberRoomsCapability],
};
