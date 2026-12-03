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
 * copy (gate note §3). At boot this module reads back only each copy's version.
 * A remove forgets the copy and the folders' names; it does not stop a run and
 * does not delete the agent's folders (W16, W20).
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
  AGENTS_SYNC_SAVE_FAILED,
  isAgentsSyncRemove,
  type AgentsSyncFactsAnswer,
  type AgentsSyncFactsPut,
  type AgentsSyncRequest,
  type AgentsSyncRequestFrame,
} from '@dorkos/shared/wire/agents';
import { COMPUTER_STATUS_MAX_FACTS, type ComputerStatusRuns } from '@dorkos/shared/wire/status';
import { logger } from '../../../../lib/logger.js';

/** The folder under the data folder that holds every synced copy. */
export const SYNCED_COPIES_DIR = path.join('agent-computer', 'synced');

/** The folder under the data folder that holds each agent's own folders. */
export const AGENT_FOLDERS_DIR = path.join('agent-computer', 'agents');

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
}

/** The outcome of one request: the answer body, or why there is none. */
export type AgentSyncOutcome =
  | { ok: true; body: AgentsSyncFactsAnswer | { agentId: string } }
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

  /** The features it serves: `agents.sync` and `agents.sync.facts`. */
  features(): readonly string[] {
    return AGENTS_SYNC_FEATURES;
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
   * Answer one request frame on the connection it came on. Never throws.
   *
   * @param frame - The request, already checked against the agreement.
   * @param emit - Send the answer back.
   */
  handle(frame: AgentsSyncRequestFrame, emit: (frame: RelayComputerFrame) => void): void {
    void this.apply(frame.request).then((outcome) =>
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
   */
  apply(request: AgentsSyncRequest): Promise<AgentSyncOutcome> {
    const { agentId } = request;
    // Before any path is joined: a folder is only ever named from a ULID.
    if (!AGENT_ID_PATTERN.test(agentId)) return Promise.resolve({ ok: false, error: NOT_AN_AGENT });
    const before = this.queues.get(agentId) ?? Promise.resolve();
    const run = before.then(async (): Promise<AgentSyncOutcome> => {
      await this.load();
      return isAgentsSyncRemove(request) ? this.remove(agentId) : this.put(request);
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

  private async put(put: AgentsSyncFactsPut): Promise<AgentSyncOutcome> {
    const { agentId } = put;
    const held = this.held.get(agentId);
    // Applied once: a put at a version this computer already holds, or an
    // older one, writes nothing.
    if (held && held.version >= put.factsVersion)
      return { ok: true, body: answerOf(agentId, held) };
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
    const next = { version: put.factsVersion, ...folders };
    this.held.set(agentId, next);
    return { ok: true, body: answerOf(agentId, next) };
  }

  private async remove(agentId: string): Promise<AgentSyncOutcome> {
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
    return { ok: true, body: { agentId } };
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
      const version = await this.versionOf(agentId);
      if (version !== null) this.held.set(agentId, { version, ...this.foldersOf(agentId) });
    }
  }

  /** The version a copy on disk names, or `null` when it does not read. */
  private async versionOf(agentId: string): Promise<number | null> {
    try {
      const copy = JSON.parse(
        await readFile(this.copyPath(agentId), 'utf8')
      ) as Partial<StoredCopy>;
      const version = copy?.factsVersion;
      return typeof version === 'number' && Number.isSafeInteger(version) && version >= 1
        ? version
        : null;
    } catch {
      return null;
    }
  }
}

function answerOf(agentId: string, held: Held): AgentsSyncFactsAnswer {
  return { agentId, homePath: held.homePath, deskPath: held.deskPath };
}
