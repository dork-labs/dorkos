/**
 * What the home records of each placed agent's sync to its computer (spec
 * `space-computer-contract` §5.5 and §9, step W11, DOR-5290): the version of
 * the facts it last made and sent, and the folders the computer answered
 * with. The only writer of `space_computer_agents`: where an agent is placed
 * is written by a move alone (`agent-moves.ts`, step W18).
 *
 * **"Synced to H"** is the home's own record of a put it sent and H
 * acknowledged: the placement names H and its `home_path` is set. The paths
 * are written only from H's answer, never from anything a computer reports.
 *
 * Each step is one transaction guarded by `host_id = H`, so an answer that
 * arrives after the agent moved writes nothing:
 *
 * - {@link PlacementSync.beginSync} raises `facts_version` before the put is
 *   sent, so a version is never sent twice for two sets of facts;
 * - {@link PlacementSync.synced} writes the answered folders, only for the
 *   version this home sent last;
 * - {@link PlacementSync.leaving} forgets the folders before a remove is sent,
 *   and raises the version, so from that moment nothing counts as synced to H
 *   and no answer to an earlier put matches `synced`'s guard.
 *
 * **Every placement write goes through {@link PlacementSync.place}**, or
 * {@link PlacementSync.unplace} for the home: a change of computer forgets the
 * folders and raises the version in the same transaction, so folders one
 * computer answered never count for another. It forgets the old computer's
 * runner lease mark too.
 *
 * @module services/space-computers/placement-sync
 */
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  lt,
  spaceComputerAgents,
  sql,
  type Db,
} from '@dorkos/db';
import { RUNNER_LEASE_MAX_LIFE_MS } from '@dorkos/shared/wire/status';

/** One placed agent, as its sync stands. */
interface SyncedPlacement {
  readonly agentId: string;
  /** The computer it is placed on. */
  readonly hostId: string;
  /** The facts version this home last made and sent; 0 before the first. */
  readonly factsVersion: number;
  /** The computer's answer, or `null` until it answered (and after a remove). */
  readonly homePath: string | null;
  readonly deskPath: string | null;
}

/** The answered folders. */
interface SyncedPaths {
  readonly homePath: string;
  readonly deskPath: string;
}

const columns = {
  agentId: spaceComputerAgents.agentId,
  hostId: spaceComputerAgents.hostId,
  factsVersion: spaceComputerAgents.factsVersion,
  homePath: spaceComputerAgents.homePath,
  deskPath: spaceComputerAgents.deskPath,
};

/** The sync columns of the placements, over one database. */
export class PlacementSync {
  /**
   * Read and write the sync columns over one database.
   *
   * @param db - The server's database.
   */
  constructor(private readonly db: Db) {}

  /**
   * One agent's placement, or `null` when it runs on the home.
   *
   * @param agentId - The agent.
   */
  placement(agentId: string): SyncedPlacement | null {
    return (
      this.db
        .select(columns)
        .from(spaceComputerAgents)
        .where(eq(spaceComputerAgents.agentId, agentId))
        .get() ?? null
    );
  }

  /**
   * Place an agent on a computer: the one writer of who is placed where. A new
   * computer forgets the folders the old one answered and raises the version,
   * in one transaction; the same computer changes nothing.
   *
   * @param agentId - The agent.
   * @param hostId - The computer's record id.
   * @param placedAt - When, ISO 8601; now by default.
   */
  place(agentId: string, hostId: string, placedAt = new Date().toISOString()): void {
    this.db.transaction((tx) => {
      const found = tx
        .select({ hostId: spaceComputerAgents.hostId })
        .from(spaceComputerAgents)
        .where(eq(spaceComputerAgents.agentId, agentId))
        .get();
      if (!found) {
        tx.insert(spaceComputerAgents).values({ agentId, hostId, placedAt }).run();
        return;
      }
      if (found.hostId === hostId) return;
      tx.update(spaceComputerAgents)
        .set({
          hostId,
          placedAt,
          homePath: null,
          deskPath: null,
          leaseUntil: null,
          leaseBootId: null,
          factsVersion: sql`${spaceComputerAgents.factsVersion} + 1`,
        })
        .where(eq(spaceComputerAgents.agentId, agentId))
        .run();
    });
  }

  /**
   * Place an agent back on the home: it is placed on no other computer.
   *
   * @param agentId - The agent.
   */
  unplace(agentId: string): void {
    this.db.delete(spaceComputerAgents).where(eq(spaceComputerAgents.agentId, agentId)).run();
  }

  /**
   * The boot an agent's runner lease last went out to, or `null` when none did.
   *
   * @param agentId - The agent.
   */
  leaseBoot(agentId: string): string | null {
    return (
      this.db
        .select({ bootId: spaceComputerAgents.leaseBootId })
        .from(spaceComputerAgents)
        .where(eq(spaceComputerAgents.agentId, agentId))
        .get()?.bootId ?? null
    );
  }

  /**
   * Record that the agents' runner leases go out to one boot of their
   * computer, before the answer that grants them leaves. The time is only a
   * mark that one was out: nothing compares it.
   *
   * @param hostId - The computer.
   * @param agentIds - The agents, each placed there.
   * @param bootId - The boot that gets them.
   * @param at - Now, on the wall clock.
   */
  leaseGranted(hostId: string, agentIds: readonly string[], bootId: string, at: number): void {
    const leaseUntil = new Date(at + RUNNER_LEASE_MAX_LIFE_MS).toISOString();
    this.db.transaction((tx) => {
      tx.update(spaceComputerAgents)
        .set({ leaseUntil, leaseBootId: bootId })
        .where(
          and(
            eq(spaceComputerAgents.hostId, hostId),
            inArray(spaceComputerAgents.agentId, [...agentIds])
          )
        )
        .run();
    });
  }

  /** Each placement a runner lease was ever granted for, for a home that just started. */
  leasesBeforeRestart(): { agentId: string; hostId: string; bootId: string | null }[] {
    return this.db
      .select({
        agentId: spaceComputerAgents.agentId,
        hostId: spaceComputerAgents.hostId,
        bootId: spaceComputerAgents.leaseBootId,
      })
      .from(spaceComputerAgents)
      .where(isNotNull(spaceComputerAgents.leaseUntil))
      .all();
  }

  /**
   * Every agent placed on one computer, the longest placed first.
   *
   * @param hostId - The computer's record id.
   */
  placedOn(hostId: string): SyncedPlacement[] {
    return this.db
      .select(columns)
      .from(spaceComputerAgents)
      .where(eq(spaceComputerAgents.hostId, hostId))
      .orderBy(asc(spaceComputerAgents.placedAt), asc(spaceComputerAgents.agentId))
      .all();
  }

  /**
   * Record a new version of the agent's facts before it is sent. Only a
   * higher version than the one recorded, and only while the agent is placed
   * on `hostId`.
   *
   * @param hostId - The computer it is sent to.
   * @param agentId - The agent.
   * @param version - The version about to be sent.
   * @returns Whether it was recorded.
   */
  beginSync(hostId: string, agentId: string, version: number): boolean {
    return this.db.transaction((tx) => {
      const result = tx
        .update(spaceComputerAgents)
        .set({ factsVersion: version })
        .where(
          and(
            eq(spaceComputerAgents.agentId, agentId),
            eq(spaceComputerAgents.hostId, hostId),
            lt(spaceComputerAgents.factsVersion, version)
          )
        )
        .run();
      return result.changes === 1;
    });
  }

  /**
   * Record the folders the computer answered a put with: only while the agent
   * is placed on `hostId`, and only for the version this home sent last.
   *
   * @param hostId - The computer that answered.
   * @param agentId - The agent.
   * @param version - The version the answered put carried.
   * @param paths - The folders it answered with.
   * @returns Whether they were recorded.
   */
  synced(hostId: string, agentId: string, version: number, paths: SyncedPaths): boolean {
    return this.db.transaction((tx) => {
      const result = tx
        .update(spaceComputerAgents)
        .set({ homePath: paths.homePath, deskPath: paths.deskPath })
        .where(
          and(
            eq(spaceComputerAgents.agentId, agentId),
            eq(spaceComputerAgents.hostId, hostId),
            eq(spaceComputerAgents.factsVersion, version)
          )
        )
        .run();
      return result.changes === 1;
    });
  }

  /**
   * Forget the folders before a remove is sent, and raise the version, so
   * nothing counts the agent as synced to `hostId` from now on and no answer
   * to an earlier put records them again. Only while it is placed there.
   *
   * @param hostId - The computer it leaves.
   * @param agentId - The agent.
   * @returns Whether a placement on `hostId` was changed.
   */
  leaving(hostId: string, agentId: string): boolean {
    return this.db.transaction((tx) => {
      const result = tx
        .update(spaceComputerAgents)
        .set({
          homePath: null,
          deskPath: null,
          factsVersion: sql`${spaceComputerAgents.factsVersion} + 1`,
        })
        .where(
          and(eq(spaceComputerAgents.agentId, agentId), eq(spaceComputerAgents.hostId, hostId))
        )
        .run();
      return result.changes === 1;
    });
  }
}
