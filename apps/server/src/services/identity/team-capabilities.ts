/**
 * The team roster, one read of every identity on this install (ADR
 * 260806-222535), as a capability the mount serves on the path the app always
 * used (DOR-4978): `team.list`, `GET /api/team`, a page at a time (DOR-4982).
 *
 * The hand route asked nobody who was calling, so an agent and a key read the
 * roster as before, now also through `dorkos call`, and an agent gets no MCP
 * tool for it. `GET /api/team/:memberId/rooms` stays a hand route
 * (`routes/team.ts`) until the member checks reach it.
 *
 * The roster is built on the computer side and wired in at boot
 * ({@link setTeamRosterReader}), with each agent's computer placement already
 * on it. Each source degrades on its own into `warnings`, which rides every
 * page; only the answer itself failing is a `500`.
 *
 * @module services/identity/team-capabilities
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';
import type { ProblemCode } from '@dorkos/shared/problem';
import { TeamRosterResponseSchema, type TeamRosterResponse } from '@dorkos/shared/team-schemas';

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

/** Set by the running server once the roster's sources exist. */
let reader: TeamRosterReader | undefined;

/**
 * Teach the roster read where to read.
 *
 * @param next - The reader; `undefined` leaves the read answering that it failed.
 */
export function setTeamRosterReader(next: TeamRosterReader | undefined): void {
  reader = next;
}

/** The sentence a failed roster answers, as the hand route said it. */
const READ_FAILED = 'The team list couldn’t be read.';

/** The roster's tool code, with the hand route's problem code and sentence. */
export const TEAM_TOOL_REFUSALS: Readonly<
  Record<string, { readonly code: ProblemCode; readonly detail: string }>
> = {
  TEAM_ROSTER_FAILED: { code: 'internal_error', detail: READ_FAILED },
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

/** The roster read; on every server, as the hand route was. */
export const teamDomain: CapabilityDomain = {
  name: 'team',
  capabilities: [teamListCapability],
};
