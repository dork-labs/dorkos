/**
 * Which agents the owner made, kept where no agent can write (spec
 * `fewer-asks` §7.3, Security's rule).
 *
 * Later phases let an agent the owner made take the owner's global choices
 * (the "Outside text" switch, trusted sources); an agent that arrived from
 * anywhere else keeps asking until a person sets it on that agent's own page.
 * That makes "the owner made it" a fact worth forging, so it is never read
 * from the agent's manifest: `createdBy` in `.dork/agent.json` is whatever the
 * file says (an adopted or discovered folder keeps it, and the reconciler
 * copies it into the registry), so a package or a cloned repository could
 * ship the owner's id. This record is written only by a server creation path,
 * at the moment it creates the agent:
 *
 * - a person creates it (`POST /api/agents`, past the person bar);
 * - an agent creates it (`create_agent`, or that route with its own token) in
 *   a turn that read nothing from outside the team, and this record counts
 *   that agent at that moment; or
 * - DorkOS mints DorkBot on a fresh install (`ensureDorkBot`, kind `dorkos`).
 *
 * Nothing else writes it. Adopted, discovered, registered-by-path and
 * marketplace-installed agents get no entry, so they are not owner-made, and
 * nor is an agent made in a marked turn (it is still made). An agent made by
 * an agent counts only while its creator passes the same test, all the way up:
 * a missing link, a loop, or any link removed or out of its folder is "not
 * owner-made". An agent made from a template a person was shown counts: a
 * person made it.
 *
 * Each entry is tied to the folder the agent was made in. An agent counts only
 * while the registry still has it there, so an id that turns up in another
 * folder (a move, or a copy of the manifest once the agent is gone) is a
 * newcomer. A removed agent stays removed, and so do the agents it made: when
 * one comes back, the owner marks it on its page.
 *
 * The person bar is the one every person-only route uses (DOR-3330): once an
 * owner account exists, a browser session; before then, the person at this
 * computer. This record is no stronger than that bar.
 *
 * Agents that existed before this record start with no entry. DorkOS has no
 * server-written row that names both a created agent's id and who created it
 * (the creation's audit row names the request, not the new id), so nothing is
 * seeded and the owner marks them. Each creation recorded here writes an
 * `agent.owner_made` audit row, the evidence a later seed can use.
 *
 * It lives in DorkOS's own data directory under `permissions/`, which agents'
 * file and shell tools may not write (`protected-paths.ts`).
 *
 * Fails closed: an unreadable record answers "not owner-made" for every agent.
 *
 * @module services/core/permissions/owner-made-record
 */
import fs from 'node:fs';
import path from 'node:path';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { OwnerMadeCreator, OwnerMadeRecordPort } from '../owner-made.js';

/** One agent's entry. */
interface Entry {
  /** `person` or `dorkos` (DorkBot) at the root of a chain; `agent` when an agent made it. */
  madeBy: 'person' | 'dorkos' | 'agent';
  /** The creating agent's id, when `madeBy` is `agent`. */
  creator?: string;
  /** The folder it was made in, as the creation pipeline registered it. */
  folder: string;
  /** When it was made. */
  at: string;
  /**
   * The agent was removed. It no longer counts, so a later folder that reuses
   * its id is a newcomer; the entry stays so agents it made keep their link.
   */
  removed?: true;
}

/** The file's shape. */
interface RecordFile {
  version: 1;
  agents: Record<string, Entry>;
}

/** Where the record lives, what it checks against, and where it reports. */
export interface OwnerMadeRecordDeps {
  /** The JSON file, inside DorkOS's data directory. */
  file: string;
  /** Where read and write failures are reported. */
  logger: { warn: (...args: unknown[]) => void };
  /** The agent the registry has in a folder now, if any. */
  agentAt: (folder: string) => { id: string } | undefined;
  /** Where each change's audit row goes (`recordAudit` at boot). */
  audit?: (input: RecordAuditInput) => unknown;
}

/** The record of which agents the owner made. */
export class OwnerMadeRecord implements OwnerMadeRecordPort {
  private agents = new Map<string, Entry>();
  private broken = false;

  /**
   * Load the record from disk.
   *
   * @param deps - The file, the registry lookup, the logger and the audit writer.
   */
  constructor(private readonly deps: OwnerMadeRecordDeps) {
    this.agents = this.readFile() ?? new Map();
  }

  /** The file's entries; empty when there is none yet, `undefined` (and closed) when unreadable. */
  private readFile(): Map<string, Entry> | undefined {
    try {
      const raw = JSON.parse(fs.readFileSync(this.deps.file, 'utf-8')) as Partial<RecordFile>;
      if (raw.version !== 1 || typeof raw.agents !== 'object' || raw.agents === null) {
        throw new Error('the record has an unknown shape');
      }
      return new Map(Object.entries(raw.agents));
    } catch (err) {
      // No file yet is the one normal miss: nobody has made an agent since.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
      this.fail(err);
      return undefined;
    }
  }

  private fail(err: unknown): void {
    if (!this.broken) {
      this.deps.logger.warn(
        '[Permissions] The record of which agents the owner made could not be used; no agent counts as owner-made until it can',
        { err: err instanceof Error ? err.message : String(err) }
      );
    }
    this.broken = true;
  }

  /**
   * Take in what another writer put in the file since it was read, before a
   * change: an entry this copy lacks is added, and a removal is never undone.
   *
   * @returns `false` when the file cannot be read, which closes the record.
   */
  private mergeFromDisk(): boolean {
    const onDisk = this.readFile();
    if (!onDisk) return false;
    for (const [agentId, theirs] of onDisk) {
      const mine = this.agents.get(agentId);
      if (!mine) this.agents.set(agentId, theirs);
      else if (theirs.removed && !mine.removed)
        this.agents.set(agentId, { ...mine, removed: true });
    }
    return true;
  }

  /** Write the record, flushed before the rename; `false` when the write failed, which also closes the record. */
  private save(): boolean {
    const tmp = `${this.deps.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
      const body: RecordFile = { version: 1, agents: Object.fromEntries(this.agents) };
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeFileSync(fd, JSON.stringify(body), 'utf-8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, this.deps.file);
      return true;
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      this.fail(err);
      return false;
    }
  }

  /**
   * Record that a server creation path just made this agent. Written once: an
   * id that already has an entry keeps it, so a second call cannot rewrite who
   * made an agent, or bring a removed one back. An agent's creation is
   * recorded only while its creator counts, so an agent that is not
   * owner-made, or has been removed, hands nothing on.
   *
   * @param agentId - The new agent's id, as the creation path minted it.
   * @param creator - Who made it.
   * @param folder - The folder it was made in, as registered.
   * @returns Whether an entry was written.
   */
  recordCreation(agentId: string, creator: OwnerMadeCreator, folder: string): boolean {
    if (this.broken || !this.mergeFromDisk() || this.agents.has(agentId)) return false;
    if (creator.kind === 'agent' && !this.isOwnerMade(creator.agentId)) return false;
    this.agents.set(agentId, {
      madeBy: creator.kind,
      ...(creator.kind === 'agent' ? { creator: creator.agentId } : {}),
      folder,
      at: new Date().toISOString(),
    });
    if (!this.save()) return false;
    this.deps.audit?.({
      action: 'agent.owner_made',
      operation: 'create',
      target: { type: 'agent', id: agentId },
      outcome: 'ok',
      change: [
        { field: 'madeBy', before: null, after: creator.kind },
        ...(creator.kind === 'agent'
          ? [{ field: 'creator', before: null, after: creator.agentId }]
          : []),
      ],
      summary:
        creator.kind === 'person'
          ? 'Recorded an agent a person made'
          : creator.kind === 'dorkos'
            ? 'Recorded DorkBot, which DorkOS made'
            : 'Recorded an agent another agent made',
    });
    return true;
  }

  /**
   * The agent was removed: it and the agents it made no longer count as
   * owner-made, and a later folder that reuses its id starts as a newcomer.
   * The entry stays, marked, so the id is never recorded again.
   *
   * @param agentId - The removed agent.
   */
  forget(agentId: string): void {
    if (this.broken || !this.mergeFromDisk()) return;
    const entry = this.agents.get(agentId);
    if (!entry || entry.removed) return;
    this.agents.set(agentId, { ...entry, removed: true });
    if (!this.save()) return;
    this.deps.audit?.({
      action: 'agent.owner_made',
      operation: 'remove',
      target: { type: 'agent', id: agentId },
      outcome: 'ok',
      change: [{ field: 'removed', before: false, after: true }],
      summary: 'A removed agent no longer counts as one the owner made',
    });
  }

  /**
   * Whether the owner made this agent: a person made it, or an agent that
   * passes this same test made it, all the way up. Every link, the agent asked
   * about and each creator above it, must have an entry, not be removed, and
   * still be where the registry has it in the folder it was made in. A missing
   * link, a removed or moved link, a loop, or an unreadable record answers
   * `false`.
   *
   * @param agentId - The agent.
   */
  isOwnerMade(agentId: string): boolean {
    if (this.broken) return false;
    const seen = new Set<string>();
    let id = agentId;
    for (;;) {
      if (seen.has(id)) return false;
      seen.add(id);
      const entry = this.agents.get(id);
      if (!entry || entry.removed) return false;
      if (this.deps.agentAt(entry.folder)?.id !== id) return false;
      if (entry.madeBy === 'person' || entry.madeBy === 'dorkos') return true;
      if (entry.madeBy !== 'agent' || !entry.creator) return false;
      id = entry.creator;
    }
  }
}
