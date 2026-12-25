/**
 * The home's sync of its agents' facts to the computers they run on (spec
 * `space-computer-contract` §5.5 and §9, step W11, DOR-5290).
 *
 * **What is sent.** A put is built from named fields only: who the agent is
 * and how it shows, its identity files, the packages its home installed and
 * approved, its `authorId`, and a `factsVersion` (`wire/agents.ts`). Nothing
 * the allow list does not name is copied, so a field added to `agent.json`
 * later never crosses by accident. It goes only to a computer that agreed
 * `agents.sync` and `agents.sync.facts`; a computer that did not is sent
 * nothing, and its connection stays as it is.
 *
 * **When.** On each status the home applies from a computer
 * ({@link AgentSync.reportApplied}): each agent placed there is sent a put when
 * the status does not name the version this home last sent, when its folders
 * are not recorded yet, or when its facts changed or are not known since this
 * process started. An agent's change (Mesh's `onAgentsChanged`) does the same
 * for that agent ({@link AgentSync.agentChanged}). A put sent again with the
 * same facts keeps its version, so a computer applies it once; new facts get
 * the next version of this home's own count, recorded before the put goes out.
 * A version a computer reports never sets one. The facts' digest lives in
 * memory only: after a restart each placed agent is sent once more, at a new
 * version.
 *
 * **Remove.** A status that names an agent this home has not placed on that
 * computer is answered with a remove. An agent missing from a status is never
 * removed: a list cut short (`factsMore`) or a dropped put only causes a put.
 * {@link AgentSync.remove} forgets the folders and raises the version first, so
 * from that moment no run from the computer counts as that agent's and no
 * answer to an earlier put records them again, then sends the remove; a put
 * still queued for the agent is never sent. An agent unregistered on the home
 * is removed the same way ({@link AgentSync.agentRemoved}), and one registered
 * again is synced again ({@link AgentSync.agentRegistered}). An agent taken off
 * its computer while that computer was away is removed at the next status that
 * names it, after a home restart too: the home's record says it is leaving
 * ({@link AgentSyncPorts.leaving}). A remove forgets the copy and its folders'
 * names; it does not stop runs or delete folders (W16, W20). With
 * `runner.lease` agreed its answer says whether the computer gave up the
 * agent's lease, and for which boot (W18).
 *
 * **Limits.** At most {@link AGENTS_SYNC_MAX_IN_FLIGHT} syncs in flight per
 * computer and one per agent; the rest wait in order.
 *
 * Everything outside this file comes through {@link AgentSyncPorts}, which
 * startup gives (`startup/space-computers.ts`).
 *
 * @module services/core/hub-relay/agent-sync/agent-sync
 */
import { createHash } from 'node:crypto';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import type { RelayError } from '@dorkos/shared/session-relay';
import {
  AGENTS_SYNC_FEATURES,
  AGENTS_SYNC_IDENTITY_FILES,
  AGENTS_SYNC_MAX_IN_FLIGHT,
  AgentsSyncManifestSchema,
  encodeAgentsSyncFrame,
  type AgentsSyncFactsAnswer,
  type AgentsSyncFactsPut,
  type AgentsSyncIdentityFile,
  type AgentsSyncManifest,
  type AgentsSyncPackage,
  type AgentsSyncRemoveAnswer,
  type AgentsSyncRequest,
  type AgentsSyncSkipReason,
} from '@dorkos/shared/wire/agents';
import { logger } from '../../../../lib/logger.js';
import type { LaunchReports } from './launch-facts.js';
import { SyncedAgents, type KeptRunAgents, type RunAgentClaim } from './synced-agents.js';

/** One placed agent, as the home's record has its sync. */
interface PlacedAgent {
  readonly agentId: string;
  readonly hostId: string;
  readonly factsVersion: number;
  readonly homePath: string | null;
  readonly deskPath: string | null;
}

/** The home's record of its placements' sync (`space-computers/placement-sync.ts`). */
interface AgentSyncPlacements {
  placement(agentId: string): PlacedAgent | null;
  placedOn(hostId: string): readonly PlacedAgent[];
  beginSync(hostId: string, agentId: string, version: number): boolean;
  synced(
    hostId: string,
    agentId: string,
    version: number,
    paths: { homePath: string; deskPath: string }
  ): boolean;
  leaving(hostId: string, agentId: string): boolean;
}

/** A computer's live connection, as far as a sync goes. */
export interface AgentSyncChannel {
  /** What the two agreed on this connection. */
  readonly agreedFeatures: readonly string[];
  /** The boot this connection's first status named; `null` before one. */
  readonly bootId: string | null;
  /** Send one put or remove and wait for its checked answer. Never rejects. */
  syncAgent(
    request: AgentsSyncRequest
  ): Promise<
    | { ok: true; body: AgentsSyncFactsAnswer | AgentsSyncRemoveAnswer }
    | { ok: false; error: RelayError }
  >;
}

/** An agent's facts, as the home reads them: what a put is built from. */
interface AgentSyncFacts {
  /** The agent's `agent.json`, whole; only the allow list is taken from it. */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** Its identity files. */
  readonly files: readonly { name: string; text: string }[];
  /** Packages its home installed and approved, each with its content hash. */
  readonly packages: readonly AgentsSyncPackage[];
  /** Its author in rooms, or `null`. */
  readonly authorId: string | null;
}

/** What the sync reads from the rest of the home. */
export interface AgentSyncPorts {
  /** The placements and their sync. */
  readonly placements: AgentSyncPlacements;
  /** The record id of the computer on a channel, by the join rule, or `null`. */
  hostOf(computerId: string): string | null;
  /** The channel id of a computer's record, or `null` when it is not linked. */
  channelOf(hostId: string): string | null;
  /** The computer's live connection, or `null` when it is away. */
  channel(computerId: string): AgentSyncChannel | null;
  /** What its latest applied status named, or `null` before one. */
  reported(computerId: string): {
    facts: readonly { agentId: string; version: number }[];
    factsMore: boolean;
    /** Its boot and runtimes, which the launch facts compare an answer against. */
    bootId?: string;
    runtimes?: readonly { type: string }[];
  } | null;
  /**
   * Whether an agent placed on a computer is being taken off it: an open move
   * is, or it is no longer registered on this home.
   */
  leaving(agentId: string, hostId: string): boolean;
  /** The agent's facts, or `null` when they cannot be read. */
  facts(agentId: string): Promise<AgentSyncFacts | null>;
  /** What each computer said would run an agent there (`launch-facts.ts`); none, nothing is kept. */
  readonly launch?: LaunchReports;
}

/** How one sync or remove ended. */
export type AgentSyncOutcome =
  /** The computer holds these facts at these folders. */
  | { kind: 'synced'; homePath: string; deskPath: string }
  /**
   * The computer forgot the agent's copy. `releasedBy` is the boot that also
   * gave up the agent's runner lease, only when it said so on the connection
   * that is still its live one (W18).
   */
  | { kind: 'removed'; releasedBy?: string }
  /** Nothing was sent, and why. */
  | { kind: 'skipped'; reason: AgentsSyncSkipReason }
  /** The agent is not placed on that computer (any more). */
  | { kind: 'not_placed' }
  /** It was sent and failed, or the facts could not be read. */
  | { kind: 'failed'; error: RelayError };

/** An agent whose facts cannot be read: nothing is sent. */
const FACTS_UNREADABLE: RelayError = {
  status: 404,
  code: 'not_found',
  message: 'That agent’s facts could not be read.',
};

/** A sync that threw on the home. */
const SYNC_FAILED: RelayError = {
  status: 500,
  code: 'internal',
  message: 'DorkOS could not sync that agent.',
};

/** The manifest fields that are text: a value too long still goes, and is refused whole. */
const TEXT_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'displayName',
  'description',
  'runtime',
  'model',
  'persona',
]);

/** Who the agent is and how it shows: the only manifest fields that cross. */
const MANIFEST_FIELDS = [
  'name',
  'displayName',
  'description',
  'runtime',
  'model',
  'effort',
  'persona',
  'personaEnabled',
] as const satisfies readonly (keyof AgentsSyncManifest)[];

/**
 * The manifest part of a put: the minted id and each named field the agent's
 * `agent.json` holds, and nothing else. A field of the wrong type is left out;
 * the strict schema then refuses what is missing or too long, and nothing is
 * sent.
 *
 * @param agentId - The agent's minted id.
 * @param manifest - Its `agent.json`, whole.
 */
function allowedManifest(
  agentId: string,
  manifest: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const picked: Record<string, unknown> = { id: agentId };
  const shape = AgentsSyncManifestSchema.shape;
  for (const field of MANIFEST_FIELDS) {
    if (!Object.hasOwn(manifest, field)) continue;
    const value = manifest[field];
    // Only a value of the field's own kind. Text past its cap still goes, so
    // the put is refused whole rather than cut.
    const kind =
      shape[field].safeParse(value).success ||
      (TEXT_FIELDS.has(field) && typeof value === 'string');
    if (value !== undefined && value !== null && kind) picked[field] = value;
  }
  return picked;
}

/**
 * Build one put from the allow list. Exported for the allow-list rows.
 *
 * @param agentId - The agent's minted id.
 * @param version - The facts version it carries.
 * @param facts - The agent's facts, as the home reads them.
 * @internal Exported for testing.
 */
export function putOf(agentId: string, version: number, facts: AgentSyncFacts): AgentsSyncFactsPut {
  return {
    op: 'agents.sync',
    agentId,
    factsVersion: version,
    authorId: facts.authorId,
    manifest: allowedManifest(agentId, facts.manifest) as AgentsSyncManifest,
    // Only the identity files the allow list names; any other name never crosses.
    files: facts.files
      .filter((file) => (AGENTS_SYNC_IDENTITY_FILES as readonly string[]).includes(file.name))
      .map(({ name, text }) => ({ name: name as AgentsSyncIdentityFile, text })),
    packages: facts.packages.map(({ name, version: pinned, contentHash, commit }) => ({
      name,
      version: pinned,
      contentHash,
      ...(commit === undefined ? {} : { commit }),
    })),
  };
}

/** The digest of what a put carries, its version aside. */
function digestOf(put: AgentsSyncFactsPut): string {
  const { factsVersion: _version, ...content } = put;
  return createHash('sha256').update(JSON.stringify(content), 'utf8').digest('base64url');
}

interface Job {
  readonly agentId: string;
  readonly kind: 'sync' | 'remove';
  readonly run: () => Promise<AgentSyncOutcome>;
  readonly done: Promise<AgentSyncOutcome>;
  readonly settle: (outcome: AgentSyncOutcome) => void;
}

/** One computer's syncs: at most {@link AGENTS_SYNC_MAX_IN_FLIGHT}, one per agent. */
class HostLane {
  private readonly running = new Set<string>();
  private readonly waiting: Job[] = [];

  /** Queue a job, or join the same one already waiting last for that agent. */
  enqueue(agentId: string, kind: Job['kind'], run: Job['run']): Promise<AgentSyncOutcome> {
    const last = this.waiting.filter((job) => job.agentId === agentId).at(-1);
    if (last?.kind === kind) return last.done;
    let settle!: Job['settle'];
    const done = new Promise<AgentSyncOutcome>((resolve) => (settle = resolve));
    this.waiting.push({ agentId, kind, run, done, settle });
    this.pump();
    return done;
  }

  private pump(): void {
    while (this.running.size < AGENTS_SYNC_MAX_IN_FLIGHT) {
      const at = this.waiting.findIndex((job) => !this.running.has(job.agentId));
      if (at === -1) return;
      const [job] = this.waiting.splice(at, 1);
      this.running.add(job!.agentId);
      void job!
        .run()
        .catch((error: unknown): AgentSyncOutcome => {
          logger.warn('[HubRelay] An agent sync failed', { error: (error as Error).name });
          return { kind: 'failed', error: SYNC_FAILED };
        })
        .then((outcome) => {
          this.running.delete(job!.agentId);
          job!.settle(outcome);
          this.pump();
        });
    }
  }
}

/** This home's sync of its agents' facts. */
export class AgentSync {
  /** The facts last sent to each computer, by digest and version: memory only. */
  private readonly sent = new Map<string, { version: number; digest: string }>();
  /** Agents a remove was sent for and no sync asked for since: a status sends them nothing. */
  private readonly withdrawn = new Set<string>();
  private readonly lanes = new Map<string, HostLane>();
  private readonly claims: SyncedAgents;

  /**
   * Hold what the sync reads.
   *
   * @param ports - See {@link AgentSyncPorts}.
   */
  constructor(private readonly ports: AgentSyncPorts) {
    this.claims = new SyncedAgents(ports.placements);
  }

  /**
   * A status from a computer was applied: send each agent placed there what it
   * lacks, and a remove for each agent it names that is not placed there.
   *
   * @param computerId - The computer's channel id.
   */
  reportApplied(computerId: string): void {
    const hostId = this.ports.hostOf(computerId);
    if (hostId === null) return;
    for (const placed of this.ports.placements.placedOn(hostId)) {
      if (!this.off(hostId, placed.agentId)) {
        void this.lane(hostId).enqueue(placed.agentId, 'sync', () =>
          this.runSync(hostId, placed.agentId, true)
        );
      }
    }
    for (const { agentId } of this.ports.reported(computerId)?.facts ?? []) {
      const placed = this.ports.placements.placement(agentId);
      if (placed?.hostId === hostId && !this.off(hostId, agentId)) continue;
      void this.lane(hostId).enqueue(agentId, 'remove', () => this.runRemove(hostId, agentId));
    }
  }

  /**
   * An agent's identity changed: send its computer the new facts.
   *
   * @param agentId - The agent.
   */
  agentChanged(agentId: string): void {
    const placed = this.ports.placements.placement(agentId);
    if (!placed || this.off(placed.hostId, agentId)) return;
    void this.lane(placed.hostId).enqueue(agentId, 'sync', () =>
      this.runSync(placed.hostId, agentId)
    );
  }

  /**
   * An agent was registered on this home, for the first time or again: its
   * placement stands, so its computer is sent it as if just placed there.
   *
   * @param agentId - The agent.
   */
  agentRegistered(agentId: string): void {
    const placed = this.ports.placements.placement(agentId);
    if (placed) this.withdrawn.delete(keyOf(placed.hostId, agentId));
    this.agentChanged(agentId);
  }

  /**
   * An agent was unregistered on this home: take it off the computer it is
   * placed on, as {@link AgentSync.remove} does, so no run counts as its from
   * that moment.
   *
   * @param agentId - The agent.
   */
  agentRemoved(agentId: string): void {
    const placed = this.ports.placements.placement(agentId);
    if (placed) void this.remove(placed.hostId, agentId);
  }

  /**
   * Send an agent's facts to the computer it is placed on, if it lacks them
   * (step W18 calls this when an agent is placed or moved).
   *
   * @param hostId - The computer's record id.
   * @param agentId - The agent.
   */
  sync(hostId: string, agentId: string): Promise<AgentSyncOutcome> {
    this.withdrawn.delete(keyOf(hostId, agentId));
    return this.lane(hostId).enqueue(agentId, 'sync', () => this.runSync(hostId, agentId));
  }

  /**
   * Take an agent off a computer: its folders are forgotten now, and its
   * version raised, so no run from that computer counts as this agent's and no
   * answer to an earlier put can record them again; then the remove is sent.
   * A put queued or in flight for it records nothing.
   *
   * @param hostId - The computer's record id.
   * @param agentId - The agent.
   */
  remove(hostId: string, agentId: string): Promise<AgentSyncOutcome> {
    const key = keyOf(hostId, agentId);
    this.ports.placements.leaving(hostId, agentId);
    this.sent.delete(key);
    this.ports.launch?.forget(hostId, agentId);
    this.withdrawn.add(key);
    return this.lane(hostId).enqueue(agentId, 'remove', () => this.runRemove(hostId, agentId));
  }

  /**
   * Keep each agent a run from a computer names only when it is synced to
   * that computer by this home's own record (`synced-agents.ts`).
   *
   * @param hostId - The computer the run came from.
   * @param claim - The agents the run names.
   */
  claim(hostId: string, claim: RunAgentClaim): KeptRunAgents {
    return this.claims.claim(hostId, claim);
  }

  /**
   * Whether an agent this home still has placed on a computer is being taken off it.
   *
   * @param hostId - The computer's record id.
   * @param agentId - The agent.
   */
  leavingFrom(hostId: string, agentId: string): boolean {
    return this.ports.placements.placement(agentId)?.hostId === hostId && this.off(hostId, agentId);
  }

  /** Whether a computer is to hold nothing of an agent, though it may be placed there still. */
  private off(hostId: string, agentId: string): boolean {
    return this.withdrawn.has(keyOf(hostId, agentId)) || this.ports.leaving(agentId, hostId);
  }

  private lane(hostId: string): HostLane {
    let lane = this.lanes.get(hostId);
    if (!lane) {
      lane = new HostLane();
      this.lanes.set(hostId, lane);
    }
    return lane;
  }

  /** The computer's live channel, or why there is none to send on. */
  private ready(hostId: string): AgentSyncChannel | AgentsSyncSkipReason {
    const computerId = this.ports.channelOf(hostId);
    const channel = computerId === null ? null : this.ports.channel(computerId);
    if (!channel) return 'computer_away';
    const agreed = AGENTS_SYNC_FEATURES.every((one) => channel.agreedFeatures.includes(one));
    return agreed ? channel : 'computer_not_ready';
  }

  /**
   * Send the agent's facts if its computer lacks them. After a status, the
   * status must also name the version this home sent; otherwise the home's own
   * acknowledged record is enough.
   */
  private async runSync(
    hostId: string,
    agentId: string,
    afterStatus = false
  ): Promise<AgentSyncOutcome> {
    const key = keyOf(hostId, agentId);
    // A remove since this put was asked for wins: it is never sent.
    if (this.off(hostId, agentId)) return { kind: 'not_placed' };
    const placed = this.ports.placements.placement(agentId);
    if (!placed || placed.hostId !== hostId) return { kind: 'not_placed' };
    if (!AGENT_ID_PATTERN.test(agentId)) return { kind: 'skipped', reason: 'agent_id_not_minted' };
    const channel = this.ready(hostId);
    if (typeof channel === 'string') return { kind: 'skipped', reason: channel };
    const facts = await this.ports.facts(agentId);
    if (!facts) return { kind: 'failed', error: FACTS_UNREADABLE };
    const computerId = this.ports.channelOf(hostId)!;
    const named = this.ports
      .reported(computerId)
      ?.facts.find((fact) => fact.agentId === agentId)?.version;
    const known = this.sent.get(key);
    const draft = putOf(agentId, placed.factsVersion, facts);
    const digest = digestOf(draft);
    // The same facts, at the version this home last sent.
    const same = known?.digest === digest && known.version === placed.factsVersion;
    const { homePath: held, deskPath: desk } = placed;
    // Launch facts not answered for the computer's current boot and runtimes:
    // the same put goes again, at the same version, for a new answer.
    const launchHeard = !(this.ports.launch?.stale(hostId, agentId) ?? false);
    const statusHolds = !afterStatus || named === placed.factsVersion;
    if (same && held !== null && desk !== null && launchHeard && statusHolds) {
      return { kind: 'synced', homePath: held, deskPath: desk };
    }
    // Versions are this home's alone: what a computer reports never sets one.
    const version = same ? placed.factsVersion : placed.factsVersion + 1;
    const put = { ...draft, factsVersion: version };
    // Checked before anything is recorded or sent: a put the computer would refuse never goes.
    const encoded = encodeAgentsSyncFrame('check', put);
    if (!encoded.ok) return { kind: 'skipped', reason: encoded.reason };
    if (!same) {
      if (!this.ports.placements.beginSync(hostId, agentId, version)) return { kind: 'not_placed' };
      this.sent.set(key, { version, digest });
    }
    const answer = await channel.syncAgent(put);
    if (!answer.ok) return { kind: 'failed', error: answer.error };
    const { homePath, deskPath, launch } = answer.body as AgentsSyncFactsAnswer;
    if (this.off(hostId, agentId)) return { kind: 'not_placed' };
    if (!this.ports.placements.synced(hostId, agentId, version, { homePath, deskPath })) {
      return { kind: 'not_placed' };
    }
    this.ports.launch?.note(hostId, agentId, version, launch);
    return { kind: 'synced', homePath, deskPath };
  }

  private async runRemove(hostId: string, agentId: string): Promise<AgentSyncOutcome> {
    // A reconciling remove for an agent placed there since is no longer wanted.
    const placed = this.ports.placements.placement(agentId);
    if (placed?.hostId === hostId && !this.off(hostId, agentId)) return { kind: 'not_placed' };
    if (!AGENT_ID_PATTERN.test(agentId)) return { kind: 'skipped', reason: 'agent_id_not_minted' };
    const channel = this.ready(hostId);
    if (typeof channel === 'string') return { kind: 'skipped', reason: channel };
    const answer = await channel.syncAgent({ op: 'agents.sync', agentId, remove: true });
    if (!answer.ok) return { kind: 'failed', error: answer.error };
    const released = (answer.body as AgentsSyncRemoveAnswer).released === true;
    // Its word counts only on the connection that is still the computer's live one.
    const boot = this.ready(hostId) === channel ? channel.bootId : null;
    return released && boot !== null ? { kind: 'removed', releasedBy: boot } : { kind: 'removed' };
  }
}

function keyOf(hostId: string, agentId: string): string {
  return `${hostId}\u0000${agentId}`;
}

let installed: AgentSync | null = null;

/**
 * Install this home's sync. Startup calls it once; `null` withdraws it.
 *
 * @param sync - The sync, or `null`.
 */
export function installAgentSync(sync: AgentSync | null): void {
  installed = sync;
}

/** This home's sync, or `null` before startup installed it and on an agent computer. */
export function agentSync(): AgentSync | null {
  return installed;
}
