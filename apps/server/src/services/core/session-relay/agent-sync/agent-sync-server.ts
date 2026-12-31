/**
 * An agent computer's copies of its agents' facts (spec
 * `space-computer-contract` §5.5, §7.3 and §9, step W11, DOR-5290): it keeps
 * what its home's `agents.sync` put sends, chooses each agent's folders under
 * its own data folder, forgets both on remove, and reports which version of
 * each agent's facts it holds in its status.
 *
 * Only an agent-computer pin's connection brings a request here, and only once
 * both sides agreed `agents.sync` (a put needs `agents.sync.facts` too,
 * `wire-clients/hub-features.ts`). Each put is applied once, by its
 * `factsVersion`: an equal or lower one writes nothing and answers with the
 * folders already chosen, so a put sent again after a drop changes nothing.
 * Requests for one agent run one at a time; each copy is written whole, to a
 * temp file then renamed, so a reader never sees half a copy.
 *
 * Where things go: the copy at `<data>/agent-computer/synced/<agentId>.json`
 * (a protected path: no agent's file tools may write it), and the folders at
 * `<data>/agent-computer/agents/<agentId>/home` and `.../desk`. A folder is
 * named only from an agent id that is a ULID, checked before any path is
 * joined.
 *
 * **The copy is a record, never a permission.** Nothing here, or anywhere,
 * reads it to decide what an agent may do: that rides only the signed rules
 * copy (gate note §3). At boot this module reads back only each copy's version
 * and the runtime and name its manifest gives. Turn code reads who an agent is
 * from the copy (`synced-agent-facts.ts`), never from the agent's own folder. A remove forgets the copy and the
 * folders' names; it does not stop a run and does not delete the agent's
 * folders (W16, W20).
 *
 * **Launch facts** (`agents.sync.launch`, W11 PR2). Given this computer's
 * runtimes ({@link ComputerRuntimes}, the same list its status names), it names
 * the optional feature, and with it agreed each put's answer says which
 * runtime would run the agent here ({@link launchRuntimeOf}). The answer is
 * worked out on each put, a resend at a version it holds too, so it follows
 * the runtimes registered now without writing the copy again. It is a report:
 * nothing here launches anything because of it.
 *
 * @module services/core/session-relay/agent-sync/agent-sync-server
 */
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import type { RelayComputerFrame, RelayError } from '@dorkos/shared/session-relay';
import {
  AGENTS_SYNC_FEATURES,
  AGENTS_SYNC_LAUNCH_FEATURE,
  AGENTS_SYNC_SAVE_FAILED,
  isAgentsSyncLaunchRuntime,
  AgentsSyncFactsPutSchema,
  isAgentsSyncRemove,
  type AgentsSyncFactsAnswer,
  type AgentsSyncFactsPut,
  type AgentsSyncLaunchRuntime,
  type AgentsSyncRequest,
  type AgentsSyncRequestFrame,
} from '@dorkos/shared/wire/agents';
import {
  COMPUTER_STATUS_MAX_FACTS,
  RuntimeTypeSchema,
  type ComputerStatusRuns,
} from '@dorkos/shared/wire/status';
import { logger } from '../../../../lib/logger.js';

/**
 * The folder under the data folder that holds every synced copy.
 *
 * @internal Exported for testing.
 */
export const SYNCED_COPIES_DIR = path.join('agent-computer', 'synced');

/** The folder under the data folder that holds each agent's own folders. */
const AGENT_FOLDERS_DIR = path.join('agent-computer', 'agents');

/** What one copy holds on disk. */
interface StoredCopy {
  readonly v: 1;
  readonly factsVersion: number;
  readonly put: AgentsSyncFactsPut;
}

/** What this computer holds for one agent, in memory. */
interface Held {
  readonly version: number;
  readonly homePath: string;
  readonly deskPath: string;
  /** The runtime the copy's manifest names, when it names one. */
  readonly runtime?: string;
  /** The agent's display name, from the copy's manifest. */
  readonly name?: string;
}

/** An agent's display name in a synced manifest: `displayName`, else `name`. */
function nameOf(
  manifest: { name?: unknown; displayName?: unknown } | undefined
): string | undefined {
  const name = manifest?.displayName || manifest?.name;
  return typeof name === 'string' && name.length > 0 ? name.slice(0, 200) : undefined;
}

/** One agent the home placed here, and the folders this computer chose for it. */
export interface PlacedAgent {
  readonly id: string;
  readonly homePath: string;
  readonly deskPath: string;
  /** Its display name, from the copy's manifest. */
  readonly name?: string;
}

/** Gives an agent's runner lease up on a remove, only when no copy of it is held (W18). */
interface LeaseRelease {
  /** Give the lease up if no copy is held here; whether nothing of the agent can act here now. */
  releaseIfIdle(agentId: string): Promise<boolean>;
}

/** This computer's runtimes, read per answer: what its status names. */
export interface ComputerRuntimes {
  /** The types of the runtimes registered here now. */
  registered(): readonly string[];
  /** This computer's default runtime type. */
  defaultType(): string;
}

/**
 * Which runtime would run an agent on this computer: the one its manifest
 * names when that is registered here, otherwise this computer's default when
 * that is, otherwise `null`. Only a runtime a launch answer may name counts.
 *
 * @internal Exported for its unit row.
 * @param named - The runtime the agent's manifest names, if any.
 * @param runtimes - This computer's runtimes.
 */
export function launchRuntimeOf(
  named: string | undefined,
  runtimes: ComputerRuntimes
): AgentsSyncLaunchRuntime | null {
  const registered = runtimes.registered();
  const runs = (type: string | undefined): type is AgentsSyncLaunchRuntime =>
    type !== undefined && registered.includes(type) && isAgentsSyncLaunchRuntime(type);
  if (runs(named)) return named;
  const fallback = runtimes.defaultType();
  return runs(fallback) ? fallback : null;
}

/** The outcome of one request: the answer body, or why there is none. */
export type AgentSyncOutcome =
  | { ok: true; body: AgentsSyncFactsAnswer | { agentId: string; released?: boolean } }
  | { ok: false; error: RelayError };

/** An agent id that is not a ULID: refused before any path is made from it. */
const NOT_AN_AGENT: RelayError = {
  status: 400,
  code: 'invalid',
  message: 'That is not an agent this computer can keep.',
};

/** The copies an agent computer keeps for its home. */
export class AgentSyncServer {
  private readonly held = new Map<string, Held>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private loaded: Promise<void> | null = null;
  private runtimes: ComputerRuntimes | null = null;
  private leases: LeaseRelease | null = null;

  /**
   * Hold this computer's data folder.
   *
   * @param dorkHome - Read per call; the live data folder in production.
   * @param writeCopy - Write one copy whole (a temp file, then a rename); injectable for tests.
   */
  constructor(
    private readonly dorkHome: () => string,
    private readonly writeCopy: (file: string, text: string) => Promise<void> = (file, text) =>
      writeFileAtomic(file, text, { mode: 0o600 })
  ) {}

  /**
   * Read this computer's runtimes for the launch facts. Startup calls it once,
   * with the source its status reads; `null` withdraws it.
   *
   * @param runtimes - This computer's runtimes.
   */
  useRuntimes(runtimes: ComputerRuntimes | null): void {
    this.runtimes = runtimes;
  }

  /**
   * Give up an agent's runner lease on a remove when nothing of it is held
   * here (W18). Startup calls it once; `null` withdraws it.
   *
   * @param leases - Gives the lease up only with no copy of the agent held, and says so.
   */
  useLeases(leases: LeaseRelease | null): void {
    this.leases = leases;
  }

  /**
   * The folder under which everything of one agent lives here, named only from
   * a ULID; `undefined` for any other id. What the end of its runner lease
   * ends the agent's chats under (W18).
   *
   * @param agentId - The agent.
   */
  agentRootOf(agentId: string): string | undefined {
    return AGENT_ID_PATTERN.test(agentId)
      ? path.join(this.dorkHome(), AGENT_FOLDERS_DIR, agentId)
      : undefined;
  }

  /**
   * The features it serves: `agents.sync` and `agents.sync.facts`, and
   * `agents.sync.launch` once it knows this computer's runtimes.
   */
  features(): readonly string[] {
    return this.runtimes
      ? [...AGENTS_SYNC_FEATURES, AGENTS_SYNC_LAUNCH_FEATURE]
      : AGENTS_SYNC_FEATURES;
  }

  /**
   * Whether the home synced this agent here: a rules copy is taken only for one (W10).
   *
   * @param agentId - The agent.
   */
  holds(agentId: string): boolean {
    return this.held.has(agentId);
  }

  /**
   * Read back the version of each copy already on disk, once, so a status
   * after a restart names what this computer holds. Only the version is read;
   * a copy that does not read is left out, and its next put writes it again.
   */
  load(): Promise<void> {
    this.loaded ??= this.readBack();
    return this.loaded;
  }

  /**
   * The `facts` and `factsMore` of this computer's status: the version it
   * holds for each agent, the first {@link COMPUTER_STATUS_MAX_FACTS} by id.
   */
  facts(): Pick<ComputerStatusRuns, 'facts' | 'factsMore'> {
    const all = [...this.held.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([agentId, held]) => ({ agentId, version: held.version }));
    return {
      facts: all.slice(0, COMPUTER_STATUS_MAX_FACTS),
      factsMore: all.length > COMPUTER_STATUS_MAX_FACTS,
    };
  }

  /**
   * Where this computer keeps an agent the home placed here: its own folder
   * and name, or `undefined` when it holds no copy for it. The kit server
   * reads the agent's folder only from here, never from the home (S8).
   *
   * @param agentId - The agent.
   */
  async placementOf(agentId: string): Promise<{ homePath: string; name?: string } | undefined> {
    if (!AGENT_ID_PATTERN.test(agentId)) return undefined;
    await this.load();
    const held = this.held.get(agentId);
    if (!held) return undefined;
    return { homePath: held.homePath, ...(held.name !== undefined ? { name: held.name } : {}) };
  }

  /** The folder every agent's own folders are under. */
  agentsDir(): string {
    return path.join(this.dorkHome(), AGENT_FOLDERS_DIR);
  }

  /** Every agent the home placed here now, as this computer holds them. */
  placed(): readonly PlacedAgent[] {
    return [...this.held].map(([id, { homePath, deskPath, name }]) => ({
      id,
      homePath,
      deskPath,
      ...(name !== undefined ? { name } : {}),
    }));
  }

  /**
   * Where an agent's home is, or would be, on this computer: chosen from its
   * id, so it is the same before its copy arrives. `undefined` for an id no
   * folder may be named from.
   *
   * @param agentId - The agent.
   */
  homeFor(agentId: string): string | undefined {
    return AGENT_ID_PATTERN.test(agentId) ? this.foldersOf(agentId).homePath : undefined;
  }

  /**
   * The home's last put for an agent, read whole from its copy, or `undefined`
   * when this computer holds none it can read.
   *
   * @param agentId - The agent.
   */
  async copyOf(agentId: string): Promise<AgentsSyncFactsPut | undefined> {
    await this.load();
    if (!this.held.has(agentId)) return undefined;
    try {
      const copy = JSON.parse(await readFile(this.copyPath(agentId), 'utf8')) as {
        put?: unknown;
      } | null;
      const put = AgentsSyncFactsPutSchema.safeParse(copy?.put);
      return put.success && put.data.agentId === agentId ? put.data : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Answer one request frame on the connection it came on. Never throws.
   *
   * @param frame - The request, already checked against the agreement.
   * @param emit - Send the answer back.
   * @param launch - Whether that connection agreed `agents.sync.launch`.
   * @param lease - Whether that connection agreed `runner.lease`: a remove's answer says `released`.
   */
  handle(
    frame: AgentsSyncRequestFrame,
    emit: (frame: RelayComputerFrame) => void,
    launch = false,
    lease = false
  ): void {
    void this.apply(frame.request, launch, lease).then((outcome) =>
      emit(
        outcome.ok
          ? { type: 'result', id: frame.id, ok: true, body: outcome.body }
          : { type: 'error', id: frame.id, ok: false, error: outcome.error }
      )
    );
  }

  /**
   * Apply one put or remove, after any earlier one for the same agent. Never
   * rejects.
   *
   * @param request - The put or the remove.
   * @param launch - Whether a put's answer carries the launch facts.
   * @param lease - Whether a remove's answer says if the runner lease was given up (W18).
   */
  apply(request: AgentsSyncRequest, launch = false, lease = false): Promise<AgentSyncOutcome> {
    const { agentId } = request;
    // Before any path is joined: a folder is only ever named from a ULID.
    if (!AGENT_ID_PATTERN.test(agentId)) return Promise.resolve({ ok: false, error: NOT_AN_AGENT });
    const before = this.queues.get(agentId) ?? Promise.resolve();
    const run = before.then(async (): Promise<AgentSyncOutcome> => {
      await this.load();
      return isAgentsSyncRemove(request) ? this.remove(agentId, lease) : this.put(request, launch);
    });
    const settled = run.catch((): AgentSyncOutcome => ({
      ok: false,
      error: AGENTS_SYNC_SAVE_FAILED,
    }));
    this.queues.set(agentId, settled);
    void settled.finally(() => {
      if (this.queues.get(agentId) === settled) this.queues.delete(agentId);
    });
    return settled;
  }

  private async put(put: AgentsSyncFactsPut, launch: boolean): Promise<AgentSyncOutcome> {
    const { agentId } = put;
    const held = this.held.get(agentId);
    // Applied once: a put at a version this computer already holds, or an
    // older one, writes nothing; its answer still reads the runtimes now.
    if (held && held.version >= put.factsVersion)
      return { ok: true, body: this.answerOf(agentId, held, launch) };
    const folders = this.foldersOf(agentId);
    try {
      await mkdir(folders.homePath, { recursive: true });
      await mkdir(folders.deskPath, { recursive: true });
      const copy: StoredCopy = { v: 1, factsVersion: put.factsVersion, put };
      await this.writeCopy(this.copyPath(agentId), JSON.stringify(copy));
    } catch (error) {
      logger.warn('[SessionRelay] Could not keep an agent’s copy', {
        error: (error as Error).name,
      });
      return { ok: false, error: AGENTS_SYNC_SAVE_FAILED };
    }
    const next = {
      version: put.factsVersion,
      ...folders,
      runtime: put.manifest.runtime,
      name: nameOf(put.manifest),
    };
    this.held.set(agentId, next);
    return { ok: true, body: this.answerOf(agentId, next, launch) };
  }

  /** A put's answer: the folders, and with `launch` the runtime that would run the agent here. */
  private answerOf(agentId: string, held: Held, launch: boolean): AgentsSyncFactsAnswer {
    const answer = { agentId, homePath: held.homePath, deskPath: held.deskPath };
    if (!launch) return answer;
    const runtime = this.runtimes ? launchRuntimeOf(held.runtime, this.runtimes) : null;
    return { ...answer, launch: { runtime } };
  }

  private async remove(agentId: string, lease: boolean): Promise<AgentSyncOutcome> {
    try {
      // `force`: an agent this computer never held is already removed.
      await rm(this.copyPath(agentId), { force: true });
    } catch (error) {
      logger.warn('[SessionRelay] Could not remove an agent’s copy', {
        error: (error as Error).name,
      });
      return { ok: false, error: AGENTS_SYNC_SAVE_FAILED };
    }
    this.held.delete(agentId);
    if (!lease) return { ok: true, body: { agentId } };
    const released = (await this.leases?.releaseIfIdle(agentId)) ?? false;
    return { ok: true, body: { agentId, released } };
  }

  /** Where one agent's copy lives. Only ever called with a ULID. */
  private copyPath(agentId: string): string {
    return path.join(this.dorkHome(), SYNCED_COPIES_DIR, `${agentId}.json`);
  }

  /** The folders this computer chooses for one agent. Only ever called with a ULID. */
  private foldersOf(agentId: string): { homePath: string; deskPath: string } {
    const root = path.join(this.dorkHome(), AGENT_FOLDERS_DIR, agentId);
    return { homePath: path.join(root, 'home'), deskPath: path.join(root, 'desk') };
  }

  private async readBack(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(path.join(this.dorkHome(), SYNCED_COPIES_DIR));
    } catch {
      return;
    }
    for (const name of names) {
      const agentId = name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
      if (!AGENT_ID_PATTERN.test(agentId) || this.held.has(agentId)) continue;
      const read = await this.readHeld(agentId);
      if (read !== null) this.held.set(agentId, { ...read, ...this.foldersOf(agentId) });
    }
  }

  /**
   * The version a copy on disk names, and the runtime and name its manifest
   * names, or `null` when it does not read. A runtime that is not one is left out.
   */
  private async readHeld(
    agentId: string
  ): Promise<Pick<Held, 'version' | 'runtime' | 'name'> | null> {
    try {
      const copy = JSON.parse(
        await readFile(this.copyPath(agentId), 'utf8')
      ) as Partial<StoredCopy>;
      const version = copy?.factsVersion;
      if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
        return null;
      }
      const runtime = RuntimeTypeSchema.safeParse(copy.put?.manifest?.runtime);
      const name = nameOf(copy.put?.manifest);
      return {
        version,
        ...(runtime.success ? { runtime: runtime.data } : {}),
        ...(name !== undefined ? { name } : {}),
      };
    } catch {
      return null;
    }
  }
}
