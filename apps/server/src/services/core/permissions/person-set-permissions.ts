/**
 * The permissions a person set for each agent, kept where the agent cannot
 * write (DOR-3107).
 *
 * An agent's own settings live in its `.dork/agent.json`, and the agent can
 * edit that file with its own tools. Until now such an edit was recorded, not
 * blocked, so one turn could raise its agent to Full autonomy. This record is
 * the floor under that file: every key a write DorkOS makes to an agent's
 * settings chose lands here too, and every read takes, key by key, the STRICTER
 * of the file and this record (`stricterPermissions`). The file can tighten an
 * agent; it can never loosen one past what a person set.
 *
 * It holds only the keys a write chose (`PersonSetWrite`). A value the agent's
 * own file holds, or one a reader worked out from both, is never copied in.
 *
 * It lives in DorkOS's own data directory, beside the observer's snapshot, so
 * an agent that can edit its own folder without asking cannot reach it.
 *
 * Fails closed, like `ArrivalRecord`: while the record cannot be read, or
 * before it has been seeded once from history (`seedPersonSetPermissions`),
 * every agent's floor is the defaults, so its file can only narrow it.
 *
 * @module services/core/permissions/person-set-permissions
 */
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { AgentPermissions } from '@dorkos/shared/permissions';
import { dropOldNames, readThroughFoldWithTrust } from '@dorkos/shared/agent-id-fold';
import type { NarrowingContext } from './arrival-narrowing.js';
import { keepStricterChoices } from './person-set/keep-stricter.js';
import { askForOldAllows } from './person-set/old-allows.js';
import { applyPersonSetWrite, type PersonSetWrite } from './person-set/person-set-write.js';

/** Where the record lives, and where to report a failure. */
export interface PersonSetPermissionsDeps {
  /** The JSON file, inside DorkOS's data directory. */
  file: string;
  /** Where read and write failures are reported. */
  logger: { warn: (...args: unknown[]) => void };
  /** The live defaults an entry that may only narrow is held to (DOR-5632). */
  defaults: () => NarrowingContext;
  /** Agents the boot fold holds at the defaults (DOR-5632, P2). */
  held?: (agentId: string) => boolean;
}

/** The file's shape: each agent's person-set settings, by agent id. */
interface RecordFile {
  version: 1;
  agents: Record<string, AgentPermissions>;
  /** Set once every Allow from before one could count was set to Ask (`old-allows.ts`). */
  oldAllowsAsk?: true;
}

/** The person-set floor under every agent's own settings file. */
export class PersonSetPermissions {
  private agents = new Map<string, AgentPermissions>();
  /** Writes made before the first seed lands, applied on top of it in order. */
  private pending: { agentId: string; write: PersonSetWrite }[] = [];
  private seeded = false;
  private broken = false;
  /** Whether every old Allow was set to Ask, in this record and in everyone's defaults. */
  private oldAllowsDone = false;
  /** The old Allows this start set to Ask, by agent id. */
  private readonly asked = new Map<string, readonly string[]>();

  /**
   * Load the record from disk.
   *
   * @param deps - The file and the logger.
   */
  constructor(private readonly deps: PersonSetPermissionsDeps) {
    this.load();
  }

  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.deps.file, 'utf-8')) as Partial<RecordFile>;
      if (raw.version !== 1 || typeof raw.agents !== 'object' || raw.agents === null) {
        throw new Error('the record has an unknown shape');
      }
      this.agents = new Map(Object.entries(raw.agents));
      this.seeded = true;
      this.broken = false;
      this.oldAllowsDone = raw.oldAllowsAsk === true;
      if (!this.oldAllowsDone) this.askForOldAllows();
    } catch (err) {
      // No file yet is the one normal miss: it is seeded from history once.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.fail(err);
    }
  }

  private fail(err: unknown): void {
    if (!this.broken) {
      this.deps.logger.warn(
        '[Permissions] The record of what a person set for each agent could not be used; every agent follows the defaults until it can',
        { err: err instanceof Error ? err.message : String(err) }
      );
    }
    this.broken = true;
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
      const tmp = `${this.deps.file}.${process.pid}.tmp`;
      const body: RecordFile = {
        version: 1,
        agents: Object.fromEntries(this.agents),
        ...(this.oldAllowsDone ? { oldAllowsAsk: true } : {}),
      };
      fs.writeFileSync(tmp, JSON.stringify(body), 'utf-8');
      fs.renameSync(tmp, this.deps.file);
      // One failed save must not hold every agent at the defaults for good.
      this.broken = false;
    } catch (err) {
      this.fail(err);
    }
  }

  /** Set every Allow saved before one could count to Ask, in memory. */
  private askForOldAllows(): void {
    for (const [agentId, stored] of this.agents) {
      const { settings, asked } = askForOldAllows(stored);
      if (asked.length === 0) continue;
      this.agents.set(agentId, settings);
      this.asked.set(agentId, asked);
    }
  }

  /**
   * Whether the old Allows were set to Ask by an earlier start, and what this start set.
   * Read before anything resolves a permission, to do the same for everyone's defaults.
   */
  oldAllows(): { done: boolean; asked: ReadonlyMap<string, readonly string[]> } {
    return { done: this.oldAllowsDone, asked: this.asked };
  }

  /**
   * Everyone's defaults were set to Ask too, so mark it done. Never before: a start that stopped
   * halfway must do it again. An unseeded record is marked when it is seeded.
   */
  finishOldAllows(): void {
    if (this.oldAllowsDone || this.broken) return;
    this.oldAllowsDone = true;
    if (!this.seeded) return;
    this.save();
    // What was read is right even when it can't be written back: its floors still hold, and the
    // next start asks again.
    this.broken = false;
  }

  /** Whether the record has been seeded once, so its floors can be trusted. */
  isSeeded(): boolean {
    return this.seeded && !this.broken;
  }

  /**
   * The floor for one agent: what a person set, or `undefined` for the
   * defaults. Also `undefined` for every agent while the record is unseeded or
   * broken, which is the fail-closed answer.
   *
   * An entry read under an old name through a fold that may not grant, or for
   * an agent the boot fold holds, is narrowed first (DOR-5632,
   * `keepStricterChoices`): it still limits the agent, and never loosens it.
   *
   * @param agentId - The agent.
   */
  get(agentId: string): AgentPermissions | undefined {
    return this.isSeeded() ? this.entry(agentId) : undefined;
  }

  /** The entry {@link get} answers with, whether or not the last save landed. */
  private entry(agentId: string): AgentPermissions | undefined {
    // An entry still under an agent's old name applies to it (DOR-5604).
    const found = readThroughFoldWithTrust(this.agents, agentId);
    if (!found) return undefined;
    if (found.trusted && this.deps.held?.(agentId) !== true) return found.value;
    return keepStricterChoices(found.value, this.deps.defaults());
  }

  /**
   * Record what a write to an agent's settings chose.
   *
   * @param agentId - The agent.
   * @param write - The keys it chose, or what it cleared.
   */
  apply(agentId: string, write: PersonSetWrite): void {
    // Before the first seed, kept and applied after it: the seed may have read
    // the history before this write was recorded.
    if (!this.seeded) {
      this.pending.push({ agentId, write });
      return;
    }
    if (this.patch(agentId, write)) this.save();
  }

  /** Apply one write to the entries in memory; whether there is anything to save. */
  private patch(agentId: string, write: PersonSetWrite): boolean {
    // A write that chose nothing and clears nothing leaves the entry as it is,
    // not narrowed: an agent held for now keeps what it had.
    if (write.kind !== 'chose') {
      const stored = readThroughFoldWithTrust(this.agents, agentId)?.value;
      const after = applyPersonSetWrite(stored, write, this.deps.defaults);
      if (isDeepStrictEqual(after, stored)) return this.broken;
    }
    // Built on the entry as it applies to the agent, so one read under an old
    // name is carried to the new id with the write, and one that may only
    // narrow is carried narrowed.
    const next = applyPersonSetWrite(this.entry(agentId), write, this.deps.defaults);
    // Written through the fold: an old name's entry never outlives this write.
    const dropped = dropOldNames(this.agents, agentId);
    const same = JSON.stringify(this.agents.get(agentId)) === JSON.stringify(next);
    if (next) this.agents.set(agentId, next);
    else this.agents.delete(agentId);
    return dropped || !same || this.broken;
  }

  /**
   * Write the first floors, once, from history (see
   * `seedPersonSetPermissions`). A no-op once seeded.
   *
   * @param floors - Each agent's floor, by agent id.
   */
  seed(floors: ReadonlyMap<string, AgentPermissions>): void {
    if (this.seeded) return;
    this.agents = new Map(floors);
    // The history the floors come from is from before an Allow could count.
    this.askForOldAllows();
    for (const { agentId, write } of this.pending) this.patch(agentId, write);
    this.pending = [];
    this.seeded = true;
    this.broken = false;
    this.save();
  }
}
