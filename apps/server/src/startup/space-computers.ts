/**
 * The computer records at boot (spec `space-computer-contract` §8, step W5,
 * DOR-5168): install the store, make the home's own record once, and repair
 * the linked computers' records.
 *
 * Only a home keeps records: a person's computer and a hub. An agent computer
 * is never one: it installs no store, and its doors refuse for good, saying its
 * home keeps them.
 *
 * The repair is the link's own write (`repairLinkedComputers`): an agent
 * computer's row with no valid record gets one, as `added`, with no minter and
 * a `repaired` event, so it never reads as linked by the space's owner; a
 * record no row names is marked unlinked. A row that is not an agent
 * computer's is left as it is. A file that does not parse changes nothing.
 *
 * The home's own record is named "This computer", never this computer's own
 * name, which often holds a person's name and would reach every caller of the
 * reads; a person renames it. It keeps this install's one-way hash beside its
 * id, as provenance lines sign it (`dork:host:` and the first 32 hex of
 * `sha256("dork:host:v1:" + lowercase(install id))`), so the two can be
 * joined; which of the two `dork:host:` means is DOR-5586's. The install id
 * is only read here, never made: the connectors make it earlier in the same
 * boot (`steps/core-stores.ts`), and a record without it keeps no hash.
 *
 * A home also syncs its placed agents' facts to their computers here (step
 * W11): each applied status, and each agent change Mesh reports
 * ({@link watchPlacedAgentChanges}), runs the sync, which writes only the
 * placements' sync columns. The launch facts each computer answers with (W11
 * PR2) are kept in memory and installed for `launchFactsOf`, which no
 * production code reads yet.
 *
 * @module startup/space-computers
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from '@dorkos/db';
import { INSTANCE_ID_FILENAME } from '../lib/instance-id.js';
import { logger } from '../lib/logger.js';
import type { ServerRole } from '../lib/server-role.js';
import type { MeshCore } from '@dorkos/mesh';
import {
  computerConnection,
  homeComputers,
  readLinkedComputersChecked,
  setLinkedComputerHostId,
  type ComputerRecordPort,
} from '../services/core/hub-relay/index.js';
import {
  AgentSync,
  agentSync,
  installAgentSync,
  type AgentSyncPorts,
} from '../services/core/hub-relay/agent-sync/agent-sync.js';
import { remoteComputersOn } from './mac-home/mac-home.js';
import { homeRunnerLeases } from '../services/core/hub-relay/runner-lease/home-runner-leases.js';
import {
  LaunchReports,
  installLaunchFacts,
} from '../services/core/hub-relay/agent-sync/launch-facts.js';
import { agentIdentityFacts } from '../services/core/agent-identity/facts/index.js';
import {
  AgentMoves,
  LeaseGrants,
  MoveStore,
  PlacementSync,
  inRecordQueue,
  installAgentMoves,
  installSpaceComputerStore,
  keepNoComputerRecords,
  linkedByOwner,
  readComputerPresenceFrom,
  recordForChannel,
  repairLinkedComputers,
  spaceComputerStore,
  type AgentMovePorts,
  type SpaceComputerRecord,
  writesComputerRecord,
  type SpaceComputerStore,
} from '../services/space-computers/index.js';
import { handComputerRecordRule } from '../services/core/capabilities/wire/wire-table.js';
import { computerFaces } from '../services/core/hub-relay/remote-face/computer-faces.js';
import { remoteRunRules } from '../services/core/hub-relay/rules-copy/remote-run-rules.js';
import { hostIdOfRef, hostRefOf } from '@dorkos/shared/space-computers';
import { auditTrail, personWhoDecided, recordAudit } from '../services/record/audit/audit-trail.js';
import { notify } from '../services/notifications/notification-service.js';
import { getRunRecord } from '../services/runs/index.js';
import { remoteRunLeases } from '../services/runs/remote-runs/remote-lease.js';
import {
  applyRemoteStatus,
  decideEarlierBoots,
} from '../services/runs/remote-runs/status-handler.js';
import { endLostContact } from '../services/runs/remote-runs/lost-contact.js';
import { RemoteChatQueue } from '../services/runs/remote-runs/remote-chat-queue.js';
import {
  clearRemoteRows,
  removeRemoteRow,
} from '../services/runs/remote-runs/remote-row-removal.js';
import { ChatComputerBindings } from '../services/runs/remote-runs/chat-bindings.js';
import { withDraftLines } from '../services/runs/remote-runs/remote-drafts.js';
import { installRunComputerNames } from '../services/runs/run-view.js';
import { setRemoteQueueSeat } from '../services/session/remote-queue/remote-queue-seat.js';
import { RemoteWaitWaker } from '../services/runs/remote-runs/remote-waits.js';
import type { AgentWork } from '../services/runs/remote-runs/agent-work.js';
import type { RemoteComputerState } from '../services/runs/remote-runs/remote-admission.js';

/** How often the home looks for remote runs it lost contact with (well under a lease). */
const LOST_CONTACT_PASS_MS = 30_000;

/**
 * The home's own record's name, until a person renames it.
 *
 * @internal Exported for testing.
 */
export const OWN_COMPUTER_NAME = 'This computer';

/** The read-only computer lookup used by extension starts on this installation. */
export function extensionStartComputerReader() {
  const records = spaceComputerStore();
  return (
    records && {
      get: (id: string) => records.get(id),
      own: () => records.all().find((record) => record.kind === 'own'),
    }
  );
}

/**
 * What the home's DorkOS tools server for agent computers reads of the computer record (W12),
 * kept here so the record's domain keeps its few importers (`computer-record-census.test.ts`).
 *
 * @param db - The machine store the placements are in.
 */
export function wireComputerReads(db: Db) {
  const placements = new PlacementSync(db);
  const moves = new MoveStore(db);
  return {
    /**
     * Whether `owner` linked the computer: `undefined` when the home has no record of it or it
     * was unlinked. Read per call, so a relink counts at the next call.
     */
    ownerLinked(hostRef: string, owner: string | null): boolean | undefined {
      const id = hostIdOfRef(hostRef);
      const record = id === null ? undefined : spaceComputerStore()?.get(id);
      if (!record || record.unlinkedAt !== null) return undefined;
      return linkedByOwner(record, owner);
    },
    /**
     * The channel id of the computer a host reference names, for a `kit.call` to it (W13):
     * `null` when the home has no record of it, it was unlinked, or it has no channel.
     */
    channelOf(hostRef: string): string | null {
      const id = hostIdOfRef(hostRef);
      const record = id === null ? undefined : spaceComputerStore()?.get(id);
      return record && record.unlinkedAt === null ? record.channelComputerId : null;
    },
    /**
     * The record id of the computer on a channel, or `null` when the home has no linked record
     * of it: what its native cards are keyed by (W16).
     */
    hostOfChannel(computerId: string): string | null {
      const linked = spaceComputerStore()
        ?.all()
        .find((one) => one.channelComputerId === computerId && one.unlinkedAt === null);
      return linked?.id ?? null;
    },
    /** The computer an agent is placed on, as a host reference, or `undefined`. */
    placementHostOf(agentId: string): string | undefined {
      const placed = placements.placement(agentId);
      return placed ? hostRefOf(placed.hostId) : undefined;
    },
    /**
     * The computer an agent is placed on, as a host reference, with the agent's home there as
     * its `agents.sync` answer named it (`null` before it answered) and whether it is being
     * moved now (W18), or `null` for none (W15).
     */
    placedOn(
      agentId: string
    ): { hostRef: string; homePath: string | null; moving: boolean } | null {
      const placed = placements.placement(agentId);
      if (!placed) return null;
      const moving = moves.open(agentId) !== undefined;
      return { hostRef: hostRefOf(placed.hostId), homePath: placed.homePath, moving };
    },
  };
}

/**
 * The name this home recorded for the computer a `dork:host:` reference names, for an approval
 * card from an agent computer (DOR-5711): `undefined` when it keeps no records, has no record of
 * it, or the computer was unlinked. Read when the card is read, so a rename shows at once.
 *
 * @param hostRef - The computer record's `dork:host:` reference.
 */
export function computerNameOfRef(hostRef: string): string | undefined {
  const id = hostIdOfRef(hostRef);
  const record = id === null ? undefined : spaceComputerStore()?.get(id);
  return record && record.unlinkedAt === null ? record.name : undefined;
}

/**
 * Who linked the computer a `dork:host:` reference names, with its name, for
 * a row about it (W17): `undefined` when the home keeps no record of it. A
 * computer's reports ahead of the home's clock are noted on that record.
 *
 * @param hostRef - The computer record's `dork:host:` reference.
 */
export function computerRecordOfRef(
  hostRef: string
): { name: string; linkedBy: string | null; noteClockAhead(): void } | undefined {
  const id = hostIdOfRef(hostRef);
  const store = spaceComputerStore();
  const record = id === null ? undefined : store?.get(id);
  if (!record || !store) return undefined;
  return {
    name: record.name,
    linkedBy: record.linkedBy,
    noteClockAhead: () => store.clockAhead(record.id),
  };
}

/**
 * An install's one-way hash, as provenance lines sign it.
 *
 * @param installId - The install's id.
 * @internal Exported for testing.
 */
export function installHostHash(installId: string): string {
  return createHash('sha256')
    .update(`dork:host:v1:${installId.toLowerCase()}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

/** This install's one-way hash, or null when it has no install id yet. */
async function ownInstallHash(dorkHome: string): Promise<string | null> {
  try {
    const id = (await readFile(path.join(dorkHome, INSTANCE_ID_FILENAME), 'utf8')).trim();
    return id ? installHostHash(id) : null;
  } catch {
    return null;
  }
}

/**
 * What the home's channel writes to the computer records (spec §4.4, §4.5):
 * when each was last present, what its hello named, and a second copy turned
 * away, with one audit entry and one notice. Every write finds its record by
 * the join rule (`recordForChannel`) inside the record queue, so it never
 * writes to a record no linked computer names.
 *
 * @param store - The records.
 * @param dorkHome - The data folder, whose linked computers' file the join reads.
 * @internal Exported for testing.
 */
export function channelRecordPort(store: SpaceComputerStore, dorkHome: string): ComputerRecordPort {
  const onRecord = (computerId: string, write: (record: SpaceComputerRecord) => void): void => {
    void inRecordQueue(async () => {
      const read = readLinkedComputersChecked(dorkHome);
      const record = read.ok ? recordForChannel(store, read.rows, computerId) : null;
      if (record) write(record);
    }).catch((error: unknown) => {
      logger.warn('[SpaceComputers] could not write what the channel saw', {
        error: (error as Error).name,
      });
    });
  };
  return {
    seen: (computerId, at) => onRecord(computerId, (record) => store.seen(record.id, at)),
    hello: (computerId, hello) => onRecord(computerId, (record) => store.heard(record.id, hello)),
    duplicate: (computerId) =>
      onRecord(computerId, (record) => {
        store.duplicateRefused(record.id);
        tellDuplicate(record);
      }),
    refused: (computerId, run) =>
      onRecord(computerId, (record) => store.homeRefused(record.id, run)),
  };
}

/**
 * What the agents' sync reads (step W11): the placements, which record a
 * channel names by the join rule (and back), the computer's live connection
 * while it is present, its latest report, and each agent's facts.
 *
 * No package reference crosses yet: Security's rule is a package this home
 * installed and approved, named by its content hash, and no install record
 * ties one to an agent's facts today.
 *
 * @param store - The records.
 * @param placements - The placements' sync columns.
 * @param moves - The agents' moves.
 * @param dorkHome - The data folder, whose linked computers' file the join reads.
 */
function agentSyncPorts(
  store: SpaceComputerStore,
  placements: PlacementSync,
  moves: MoveStore,
  dorkHome: string
): AgentSyncPorts {
  const hostOf = (computerId: string): string | null => {
    const read = readLinkedComputersChecked(dorkHome);
    return read.ok ? (recordForChannel(store, read.rows, computerId)?.id ?? null) : null;
  };
  return {
    placements,
    hostOf,
    channelOf: (hostId) => {
      const channel = store.get(hostId)?.channelComputerId ?? null;
      return channel !== null && hostOf(channel) === hostId ? channel : null;
    },
    channel: (computerId) =>
      homeComputers.present(computerId) ? computerConnection(computerId) : null,
    reported: (computerId) => homeComputers.reports.latest(computerId)?.runs ?? null,
    leaving: (agentId, hostId) => leavingComputer(moves, agentId, hostId),
    facts: async (agentId) => {
      const facts = await agentIdentityFacts.get(agentId);
      if (!facts) return null;
      return {
        manifest: facts.manifest,
        files: facts.files,
        packages: [],
        authorId: facts.authorId,
      };
    },
  };
}

/** Whether Mesh knows an agent; every agent counts as known until Mesh runs. */
let registered: (agentId: string) => boolean = () => true;

/**
 * Whether an agent placed on a computer is being taken off it (W18): it is no
 * longer registered here, or a move of it still waits on that computer. It is
 * then neither synced there nor granted a runner lease.
 */
function leavingComputer(moves: MoveStore, agentId: string, hostId: string): boolean {
  if (!registered(agentId)) return true;
  const move = moves.open(agentId);
  return move?.phase === 'draining' && move.fromHostId === hostId;
}

/**
 * Grant each computer the runner leases of the agents placed on it (W18): in
 * the answer to each status its live connection sends. A lease that was out
 * when this home stopped is counted one full length from its start first.
 *
 * @param store - The records.
 * @param placements - The placements.
 * @param ports - Which record a channel names, and which agents are leaving one.
 */
function grantRunnerLeases(
  store: SpaceComputerStore,
  placements: PlacementSync,
  { hostOf, leaving }: Pick<AgentSyncPorts, 'hostOf' | 'leaving'>
): void {
  for (const { hostId, agentId, bootId } of placements.leasesBeforeRestart()) {
    homeRunnerLeases.ensureAfterBoot(hostId, agentId, bootId);
  }
  const grants = new LeaseGrants({
    placements,
    leases: homeRunnerLeases,
    enabled: remoteComputersOn,
    hostOf,
    leaving,
    overCap: (hostId, count) => store.noRunnerLease(hostId, count),
  });
  homeComputers.setLeases((computerId, bootId) => grants.grantsFor(computerId, bootId));
}

/** The work a move asks after; the remote hand-over sets it, which knows each chat's agent. */
let agentWork: Pick<AgentWork, 'running' | 'worksHere'> | null = null;

/**
 * Hand the moves the reads of an agent's work (W18). Until then no agent moves.
 *
 * @param work - The reads.
 */
export function setAgentWork(work: Pick<AgentWork, 'running' | 'worksHere'> | null): void {
  agentWork = work;
}

/** Record one step of a move, or a refused one: who, which agent, and both computers (W18). */
function auditMove(
  store: SpaceComputerStore,
  row: Pick<Parameters<typeof recordAudit>[0], 'actor' | 'action' | 'outcome' | 'summary'> & {
    readonly agentId: string;
    readonly from: string | null;
    readonly to: string;
    readonly reason?: string;
  }
): void {
  const { agentId, from, to, reason, ...rest } = row;
  const named = (hostId: string | null) =>
    hostId === null ? null : { host: hostRefOf(hostId), name: store.get(hostId)?.name ?? null };
  recordAudit({
    ...rest,
    operation: 'modify',
    target: { type: 'agent', id: agentId },
    change: [{ field: 'computer', before: named(from), after: named(to) }],
    ...(reason !== undefined ? { reason } : {}),
  });
}

/**
 * The agents' moves between computers (W18): the record's own rows and the
 * lease views decide each step, and the old computer hears of it through the
 * rules copies and the agents' sync.
 *
 * @param db - The machine store.
 * @param store - The records.
 * @param placements - The placements.
 */
function composeAgentMoves(
  db: Db,
  store: SpaceComputerStore,
  placements: PlacementSync
): AgentMoves {
  const system = () => auditTrail()?.accounts.system();
  const channelOf = (hostId: string) => store.get(hostId)?.channelComputerId ?? null;
  const ports: AgentMovePorts = {
    moves: new MoveStore(db),
    placements,
    computers: {
      get: (hostId) => store.get(hostId),
      home: () => store.all().find((record) => record.kind === 'own')?.id,
    },
    leases: homeRunnerLeases,
    enabled: remoteComputersOn,
    known: (agentId) => registered(agentId),
    // Work that can't be read counts as work: nothing moves on a guess.
    running: (agentId) => !getRunRecord() || (agentWork?.running(agentId) ?? true),
    worksHere: (agentId) => agentWork?.worksHere(agentId) ?? true,
    dropCopies: async (hostId, agentId) => {
      const channel = channelOf(hostId);
      if (channel !== null) await remoteRunRules()?.agentLeaves(channel, agentId);
    },
    remove: async (hostId, agentId) => {
      const outcome = await agentSync()?.remove(hostId, agentId);
      return outcome?.kind === 'removed' ? (outcome.releasedBy ?? null) : null;
    },
    sync: (hostId, agentId) => void agentSync()?.sync(hostId, agentId),
    leaseNamed: (hostId, agentId) => {
      const channel = channelOf(hostId);
      const bootId = channel === null ? undefined : homeComputers.reports.latest(channel)?.bootId;
      return bootId !== undefined && runnerLeaseNamed(hostRefOf(hostId), agentId, bootId);
    },
    wakeStarts: () => getRunRecord()?.effects.wakeAllStarts(true),
    transaction: (work) => db.transaction(() => work()),
    person: () => personWhoDecided().accountId,
    failed: (error) =>
      logger.warn('[SpaceComputers] an agent’s move could not go on; it is tried again', {
        error: (error as Error).name,
      }),
    audit: (move, event) => {
      const asked = event.kind === 'asked';
      const actor = asked ? personWhoDecided() : system();
      const by = `Asked by ${move.askedBy}`;
      auditMove(store, {
        ...(actor ? { actor } : {}),
        action: `agents.place.${event.kind}`,
        outcome: 'ok',
        agentId: move.agentId,
        from: move.fromHostId,
        to: move.toHostId,
        ...(asked
          ? { summary: 'A person asked to move an agent to another computer' }
          : event.kind === 'placed'
            ? {
                summary: 'An agent was placed on another computer',
                reason:
                  event.releasedBy === null
                    ? `${by}; the wait for the old computer ran out or was not needed`
                    : `${by}; ${hostRefOf(move.fromHostId)}, boot ${event.releasedBy}, gave the agent up`,
              }
            : {
                summary: 'An agent’s move ended',
                reason: event.superseded ? `${by}; a new move took its place` : by,
              }),
      });
    },
    refused: (ask, from, why) =>
      auditMove(store, {
        actor: personWhoDecided(),
        action: 'agents.place.refused',
        outcome: 'refused',
        summary: 'A move of an agent to another computer was refused',
        agentId: ask.agentId,
        from,
        to: ask.hostId,
        reason: why,
      }),
  };
  return new AgentMoves(ports);
}

/**
 * Send a placed agent's new facts to its computer whenever Mesh reports a
 * change to it, and take an unregistered one off its computer at once, so no
 * run from there counts as its; one registered again goes back to it. A change
 * also reaches the agent's live remote runs as a new rules copy where their
 * rules changed. From here on an agent Mesh does not know is on its way off
 * its computer. Called once, after Mesh starts; nothing on an agent computer.
 *
 * @param mesh - Mesh, when it is running.
 */
export function watchPlacedAgentChanges(
  mesh: Pick<MeshCore, 'onAgentsChanged' | 'get'> | undefined
): void {
  if (!mesh) return;
  registered = (agentId) => mesh.get(agentId) !== undefined;
  mesh.onAgentsChanged((change) => {
    if (change.kind === 'removed') agentSync()?.agentRemoved(change.agentId);
    else if (change.kind === 'registered') agentSync()?.agentRegistered(change.agentId);
    else agentSync()?.agentChanged(change.agentId);
    // A lowered level reaches the agent's live remote runs at once, as a new copy (G9).
    void remoteRunRules()
      ?.agentChanged(change.agentId)
      .catch((error: unknown) => {
        logger.warn('[SpaceComputers] could not push an agent change to its remote runs', {
          error: (error as Error).name,
        });
      });
  });
}

/**
 * Reconcile the runs this home sent a computer with the status it just
 * applied (step W15, `status-handler.ts`): only runs this home sent to that
 * very boot are acted on.
 *
 * @param recordId - The computer's record, by the join rule; `null` when none.
 * @param computerId - The computer's channel id.
 * @internal Exported for testing.
 */
export function reconcileRemoteRuns(recordId: string | null, computerId: string): void {
  const record = getRunRecord();
  const report = homeComputers.reports.latest(computerId);
  if (!record || !report || recordId === null) return;
  try {
    const deps = {
      runs: record.store,
      leases: remoteRunLeases,
      // A run back in line or decided is let go on its face: its next start renders fresh.
      release: (runId: string) => computerFaces()?.release(computerId, runId),
    };
    applyRemoteStatus(deps, hostRefOf(recordId), report.runs);
    const decided = decideEarlierBoots(deps, hostRefOf(recordId), report.runs);
    if (decided.length > 0) {
      logger.info('[SpaceComputers] decided runs of a computer’s earlier boot', { decided });
    }
  } catch (error) {
    // The next status reconciles again; nothing here is lost by waiting for it.
    logger.warn('[SpaceComputers] could not reconcile a computer’s runs', {
      error: (error as Error).name,
    });
  }
}

/**
 * Serve a chat bound to another computer from the home's remote queue,
 * through the same queue API as this Mac's (W15, `remote-chat-queue.ts`).
 *
 * @param db - The machine store.
 */
function seatRemoteQueue(db: Db): void {
  const queue = new RemoteChatQueue(db);
  const bindings = new ChatComputerBindings(db);
  setRemoteQueueSeat({
    // Its binding, or words that wait here because its agent runs, or ran, elsewhere (W18).
    owns: (sessionId) => bindings.get(sessionId) !== undefined || queue.list(sessionId).length > 0,
    // A restored draft says why its words came back, naming the computer as the home does (W17).
    list: (sessionId) => withDraftLines(db, queue.list(sessionId), computerNameOfRef),
    edit: (sessionId, messageId, edit) => queue.edit(sessionId, messageId, edit),
    remove: (sessionId, messageId) => removeRemoteRow(getRunRecord(), queue, sessionId, messageId),
    clear: (sessionId) => clearRemoteRows(getRunRecord(), queue, sessionId),
  });
}

/**
 * A computer as the home knows it now: present, the features its live
 * connection agreed, its boot and whether its outbox is full (W15). The remote
 * hand-over (`computers/remote-hand-over.ts`) reads the same.
 *
 * @param computerId - The computer's channel id.
 */
export function remoteComputerStateOf(computerId: string): RemoteComputerState {
  const report = homeComputers.reports.latest(computerId);
  return {
    present: homeComputers.present(computerId),
    agreed: computerConnection(computerId)?.agreedFeatures ?? [],
    bootId: report?.bootId ?? null,
    outboxFull: report?.runs.outboxFull ?? false,
  };
}

/**
 * Whether an agent may be started on a computer now (W18): its latest status,
 * of exactly this boot, names the agent's runner lease, and this home granted
 * the lease to that boot and still counts it.
 *
 * @param hostRef - The computer record's `dork:host:` reference.
 * @param agentId - The agent.
 * @param bootId - The boot the start is for.
 */
export function runnerLeaseNamed(hostRef: string, agentId: string, bootId: string): boolean {
  const hostId = hostIdOfRef(hostRef);
  const channel =
    hostId === null ? null : (spaceComputerStore()?.get(hostId)?.channelComputerId ?? null);
  if (hostId === null || channel === null) return false;
  const report = homeComputers.reports.latest(channel);
  return (
    report?.bootId === bootId &&
    report.leasesHeld.has(agentId) &&
    homeRunnerLeases.grantedTo(hostId, agentId, bootId) &&
    homeRunnerLeases.leftMs(hostId, agentId) > 0
  );
}

/** Count on a computer's record a start it refused for want of the lease its status named (W18). */
export function noteLeaseRefused(hostRef: string): void {
  const hostId = hostIdOfRef(hostRef);
  if (hostId === null) return;
  spaceComputerStore()?.noRunnerLease(hostId);
  logger.warn('[SpaceComputers] a computer refused a start for want of its runner lease', {
    hostId,
  });
}

/** End every remote run whose lease on the home ran out with no contact (W15, `lost-contact.ts`). */
function endRemoteRunsOutOfContact(): void {
  const record = getRunRecord();
  if (!record) return;
  try {
    const release = (runId: string) => computerFaces()?.releaseRun(runId);
    const ended = endLostContact({ runs: record.store, leases: remoteRunLeases, release });
    if (ended.length > 0) logger.info('[SpaceComputers] lost contact with remote runs', { ended });
  } catch (error) {
    logger.warn('[SpaceComputers] could not end remote runs out of contact', {
      error: (error as Error).name,
    });
  }
}

/** One audit entry and one notice for a second copy turned away. */
function tellDuplicate(record: SpaceComputerRecord): void {
  const hostId = hostRefOf(record.id);
  const system = auditTrail()?.accounts.system();
  recordAudit({
    ...(system ? { actor: system } : {}),
    source: { surface: 'relay' },
    action: 'hub.relay.computer.duplicate',
    operation: 'auth',
    outcome: 'refused',
    summary: 'A second copy of a computer was turned away',
    target: { type: 'computer', id: hostId, name: record.name },
    // Read by the person who linked it, when a person did; otherwise by the space.
    ...(record.linkedBy
      ? { visibility: 'participants' as const, participants: [record.linkedBy] }
      : {}),
  });
  void notify('computer.duplicate', { hostId, name: record.name }).catch((error: unknown) => {
    logger.warn('[SpaceComputers] could not raise the duplicate notice', {
      error: (error as Error).name,
    });
  });
}

/**
 * Install the computer records and repair them. Logs and goes on when the
 * repair fails: a record is made again at the next boot or link.
 *
 * @param input - The database, the data folder and this server's role.
 */
export async function startSpaceComputers(input: {
  db: Db;
  dorkHome: string;
  role: ServerRole;
}): Promise<void> {
  // The record's own rule for what writes it, for the home's table of calls from agent computers.
  handComputerRecordRule(writesComputerRecord);
  if (input.role === 'agent-computer') {
    keepNoComputerRecords();
    installAgentMoves(null);
    return;
  }
  const store = installSpaceComputerStore(input.db);
  homeComputers.setRecord(channelRecordPort(store, input.dorkHome));
  const placements = new PlacementSync(input.db);
  registered = () => true;
  const ports = agentSyncPorts(store, placements, new MoveStore(input.db), input.dorkHome);
  grantRunnerLeases(store, placements, ports);
  // What each computer says would run an agent there: a label, read by nothing yet.
  const launch = new LaunchReports({ ...ports, steady: () => homeComputers.clock.steady() });
  installLaunchFacts(launch);
  const sync = new AgentSync({ ...ports, launch });
  installAgentSync(sync);
  const moves = composeAgentMoves(input.db, store, placements);
  installAgentMoves(moves);
  // A computer that can take runs again wakes the runs that wait on it (§6.4).
  const waker = new RemoteWaitWaker(() => getRunRecord()?.effects.wakeAllStarts());
  homeComputers.onReport((computerId) => {
    sync.reportApplied(computerId);
    reconcileRemoteRuns(ports.hostOf(computerId), computerId);
    installRunComputerNames(computerNameOfRef);
    moves.tick();
    waker.noteState(computerId, remoteComputerStateOf(computerId));
    waker.noteLeases(computerId, homeComputers.reports.latest(computerId)?.leasesHeld ?? new Set());
  });
  setInterval(() => {
    endRemoteRunsOutOfContact();
    moves.tick();
  }, LOST_CONTACT_PASS_MS).unref();
  seatRemoteQueue(input.db);
  readComputerPresenceFrom({
    present: (computerId) => homeComputers.present(computerId),
    lastHeardAt: (computerId) => homeComputers.presence.lastHeardAt(computerId),
  });
  try {
    store.ensureOwn({
      name: OWN_COMPUTER_NAME,
      installHostHash: await ownInstallHash(input.dorkHome),
    });
    const repaired = await repairLinkedComputers(store, {
      read: () => readLinkedComputersChecked(input.dorkHome),
      writeHostId: (computerId, hostRef) =>
        setLinkedComputerHostId(computerId, hostRef, input.dorkHome),
    });
    if (repaired.made > 0 || repaired.unlinked > 0 || repaired.failed > 0) {
      logger.info('[SpaceComputers] repaired the computer records', {
        made: repaired.made,
        unlinked: repaired.unlinked,
        failed: repaired.failed,
      });
    }
  } catch (error) {
    logger.warn('[SpaceComputers] the computer records could not be repaired', {
      error: (error as Error).name,
    });
  }
  // The home's own record is made by now: go on with each move this home stopped in.
  moves.resume();
}
