import { projectComputerPlacement } from './computer-placement.js';
/**
 * The team roster — one read of every identity on this install, and what one of
 * those identities is part of.
 *
 * **Two reads and no write path, and that is the decision rather than an
 * omission** (ADR 260806-222535): the roster is a projection over `authors` and
 * the mesh cache, every id it returns already existed, and a write surface would
 * fork a third identity model beside two the repo has already converged on.
 * Identities are created where they were always created — an author by the rooms
 * domain, an agent by the mesh.
 *
 * `GET /api/team/:memberId/rooms` joined it later (spec `profile-unification`
 * §3.2) and belongs here rather than under `/api/rooms` because the id in that
 * path is a ROSTER id: half the time it is a mesh manifest ULID, which the rooms
 * domain has no business knowing about. The translation lives in
 * `services/identity/member-rooms.ts`.
 *
 * Both are capabilities the mount serves (`team.list` and `team.member_rooms`,
 * `services/identity/team-capabilities.ts`, DOR-4978); this module builds the
 * readers they read, handing the registries to {@link aggregateTeamRoster} and
 * {@link listMemberRooms} as reads.
 *
 * @module routes/team
 */
import type { DisplayNameSource } from '@dorkos/shared/config-schema';
import { logError, logger } from '../lib/logger.js';
import type {
  TeamMemberRoomsReader,
  TeamRosterReader,
} from '../services/identity/team-capabilities.js';
import type { AuthorRegistry } from '../services/rooms/author-registry.js';
import {
  aggregateTeamRoster,
  type TeamAgentSource,
  type TeamClaimSource,
  type TeamRoomSource,
} from '../services/identity/aggregate-team.js';
import { listMemberRooms } from '../services/identity/member-rooms.js';
import type { RoomStore } from '../services/rooms/room-store.js';

/** The mesh reads the team reads need, narrowed to them. */
export interface TeamMeshReader {
  listWithHealth(filters?: Record<string, never>): TeamAgentSource[];
  /**
   * The registry's project directories, which `listWithHealth()` strips.
   *
   * A SECOND read rather than a reach into the registry behind the mesh: both
   * are already-public, already-cheap listings of the same small table, and
   * joining them here keeps the strip that protects every OTHER consumer of the
   * mesh exactly where it is. The roster is the operator's own cockpit, so it is
   * entitled to the path (spec `profile-unification` §3.1); a room is not, and
   * nothing about that changes here.
   */
  listWithPaths(): Array<{ id: string; projectPath: string }>;
  /** Gives every agent its nickname before its face is served (DOR-3065). */
  ensureNicknames?(): Promise<void>;
}

/** The room reads the team reads need, narrowed to them. */
export type TeamRoomsReader = Pick<RoomStore, 'listRoomsForMember' | 'listMembersForRooms'>;

/** What the team reads read. Every dependency is a reader; none of them writes. */
export interface TeamRouterDeps {
  /** The rooms domain's author registry — the people on this install. */
  authors: Pick<AuthorRegistry, 'listActive'>;
  /**
   * The room store, for `GET /:memberId/rooms`.
   *
   * Required, unlike {@link TeamRouterDeps.meshCore}: the rooms subsystem is
   * built unconditionally at boot, so an optional dependency here would only
   * buy a degradation path that nothing can reach and every reader would have
   * to keep believing.
   */
  rooms: TeamRoomsReader;
  /**
   * The mesh registry, when it started. Absent is a degraded roster (a
   * `warnings[]` entry), never a failed request — the person reading the page
   * is still on it.
   */
  meshCore?: TeamMeshReader;
  /**
   * `RoomService.listActiveClaims()` — every room turn in flight right now.
   *
   * The one signal that says an agent is WORKING rather than merely seen
   * recently.
   */
  activeClaims: () => TeamClaimSource[];
  /**
   * Every room, archived ones included, for naming the room a claim is held in.
   *
   * Called only when a claim exists, so an idle install never runs it.
   */
  listRooms: () => TeamRoomSource[];
  /**
   * Project directory → the newest session `updatedAt` there, across every
   * runtime (`listRecentSessions().agentActivity`).
   */
  sessionActivity: () => Promise<Record<string, string>>;
  /** `readOwnerAccount()` — the account that owns this install, or `null`. */
  ownerAccount: () => { id: string; name: string } | null;
  /** The owner's address, looked up by user id. */
  ownerEmail: (userId: string) => string | null;
  /** `config.profile.displayName`. */
  configDisplayName: () => string | null;
  /** `config.profile.displayNameSource` — who wrote that name (DOR-1022). */
  configDisplayNameSource: () => DisplayNameSource | null;
  /** `config.agents.defaultAgent`. */
  defaultAgentName: () => string | null;
}

/**
 * The whole roster, as `team.list` reads it: per-source degradation in the
 * ADR-0310 envelope, `{ members, warnings? }`, with each agent's computer
 * placement on it. `warnings` is omitted entirely when every source read
 * cleanly.
 *
 * Every dependency goes over as a THUNK, and that is the contract rather than
 * a style: `aggregateTeamRoster` reads each one inside its own degradation
 * envelope, so a locked database or a corrupt `config.json` costs exactly what
 * that read knew and the roster still answers. It also gets freshness right
 * for free: an install becomes owned partway through its life (the
 * enable-login flow), so the account is read per call and never captured.
 *
 * @param deps - The registries and config readers the roster aggregates.
 * @returns The reader, for `setTeamRosterReader`.
 */
export function teamRosterReader(deps: TeamRouterDeps): TeamRosterReader {
  return async () => {
    const mesh = deps.meshCore;
    const roster = await aggregateTeamRoster({
      listPeople: () => deps.authors.listActive('human'),
      listAgentAuthors: () => deps.authors.listActive('agent'),
      listAgents: async () => {
        if (!mesh) throw new Error('The agent registry is not running.');
        await mesh.ensureNicknames?.();
        // The public listing strips the project directory; the profile needs
        // it. Joined here, from the mesh's own paths listing, so the strip
        // that keeps `/Users/…` out of a shared room stays exactly where it
        // is and this one entitled reader puts it back for itself.
        const pathById = new Map(mesh.listWithPaths().map((a) => [a.id, a.projectPath]));
        return mesh.listWithHealth().map((agent) => {
          const projectPath = pathById.get(agent.id);
          return projectPath ? { ...agent, projectPath } : agent;
        });
      },
      listClaims: () => deps.activeClaims(),
      listRooms: () => deps.listRooms(),
      sessionActivity: () => deps.sessionActivity(),
      account: () => {
        const owner = deps.ownerAccount();
        if (!owner) return null;
        return { id: owner.id, name: owner.name, email: deps.ownerEmail(owner.id) };
      },
      configDisplayName: () => deps.configDisplayName(),
      configDisplayNameSource: () => deps.configDisplayNameSource(),
      defaultAgentName: () => deps.defaultAgentName(),
    });
    return {
      ...roster,
      members: roster.members.map((member) =>
        member.agent ? { ...member, agent: projectComputerPlacement(member.agent) } : member
      ),
    };
  };
}

/**
 * The member rooms read, as `team.member_rooms` reads it: where one roster
 * member can be found (spec `profile-unification` §3.2), or `null` for an id
 * this install has never heard of. A member who is simply in no rooms answers
 * an empty list, because those are different sentences on a profile. A failed
 * read throws: "you are in no rooms" must never mean "the database did not
 * answer".
 *
 * @param deps - The registries the read joins.
 * @returns The reader, for `setTeamMemberRoomsReader`.
 */
export function teamMemberRoomsReader(deps: TeamRouterDeps): TeamMemberRoomsReader {
  return (memberId) =>
    listMemberRooms(memberId, {
      listPeople: () => deps.authors.listActive('human'),
      listAgentAuthors: () => deps.authors.listActive('agent'),
      listRoomsForAuthor: (authorId) => deps.rooms.listRoomsForMember(authorId),
      listMembersForRooms: (roomIds) => deps.rooms.listMembersForRooms(roomIds),
      isRegisteredAgent: (id) => knowsAgent(deps.meshCore, id),
    });
}

/**
 * Whether the mesh has an agent registered under this id.
 *
 * The half of "is this member real" that `authors` cannot answer: an agent gets
 * its author row the first time it is in a room, so a freshly registered one is
 * on the roster with no row at all.
 *
 * A mesh that is absent or unreadable answers `false`, which turns that one case
 * into a 404 rather than an empty list. That is the honest trade: without the
 * registry there is nothing left that can tell an unknown id from a new agent,
 * and a 404 says "I could not place this" while `{ rooms: [] }` would claim to
 * know.
 */
function knowsAgent(mesh: TeamMeshReader | undefined, memberId: string): boolean {
  if (!mesh) return false;
  try {
    return mesh.listWithHealth().some((agent) => agent.id === memberId);
  } catch (err) {
    logger.warn('[Team] agent registry unreadable while placing a member id', logError(err));
    return false;
  }
}
