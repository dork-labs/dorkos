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

/**
 * A person's own word on one agent, set on its page, in the Settings list or
 * on the one-time question. It decides before any creation entry: `marked`
 * counts the agent as owner-made while the registry still has it in the folder
 * it was marked in; `unmarked` never counts it, whatever made it.
 */
export interface OwnerMadeMark {
  state: OwnerMadeMarkState;
  /** The folder the registry had the agent in when it was marked. */
  folder: string;
  /** When it was set. */
  at: string;
}

/** A person's mark on one agent. */
export type OwnerMadeMarkState = 'marked' | 'unmarked';

/** The one-time question's answer: the person confirmed which agents they made, or dismissed it. */
export interface OwnerMadePromptAnswer {
  answer: 'confirmed' | 'dismissed';
  at: string;
}

/** A person left a moved agent's notice as it was, in the folder it had moved to. */
interface MovedLeft {
  folder: string;
  at: string;
}

/** The file's shape. `marks`, `prompt` and `movedLeft` are absent in a file written before them. */
interface RecordFile {
  version: 1;
  agents: Record<string, Entry>;
  marks?: Record<string, OwnerMadeMark>;
  prompt?: OwnerMadePromptAnswer;
  movedLeft?: Record<string, MovedLeft>;
}

/** What the file holds, read. */
interface Parsed {
  agents: Map<string, Entry>;
  marks: Map<string, OwnerMadeMark>;
  prompt?: OwnerMadePromptAnswer;
  movedLeft: Map<string, MovedLeft>;
}

/** An optional map in the file: absent, or an object. */
const isMapOrAbsent = (v: unknown): boolean =>
  v === undefined || (typeof v === 'object' && v !== null);

/** Merge two copies of a keyed map: the file's wins unless this copy's is newer. */
function newestOf<T extends { at: string }>(
  onDisk: Map<string, T>,
  mine: Map<string, T>
): Map<string, T> {
  const out = new Map(onDisk);
  for (const [id, value] of mine) {
    const theirs = out.get(id);
    if (theirs && value.at > theirs.at) out.set(id, value);
  }
  return out;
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
  private marks = new Map<string, OwnerMadeMark>();
  private prompt: OwnerMadePromptAnswer | undefined;
  private movedLeft = new Map<string, MovedLeft>();
  private broken = false;

  /**
   * Load the record from disk.
   *
   * @param deps - The file, the registry lookup, the logger and the audit writer.
   */
  constructor(private readonly deps: OwnerMadeRecordDeps) {
    const parsed = this.readFile();
    if (parsed) {
      this.agents = parsed.agents;
      this.marks = parsed.marks;
      this.prompt = parsed.prompt;
      this.movedLeft = parsed.movedLeft;
    }
  }

  /** The file's contents; empty when there is none yet, `undefined` (and closed) when unreadable. */
  private readFile(): Parsed | undefined {
    try {
      const raw = JSON.parse(fs.readFileSync(this.deps.file, 'utf-8')) as Partial<RecordFile>;
      if (
        raw.version !== 1 ||
        typeof raw.agents !== 'object' ||
        raw.agents === null ||
        !isMapOrAbsent(raw.marks) ||
        !isMapOrAbsent(raw.movedLeft)
      ) {
        throw new Error('the record has an unknown shape');
      }
      return {
        agents: new Map(Object.entries(raw.agents)),
        marks: new Map(Object.entries(raw.marks ?? {})),
        ...(raw.prompt ? { prompt: raw.prompt } : {}),
        movedLeft: new Map(Object.entries(raw.movedLeft ?? {})),
      };
    } catch (err) {
      // No file yet is the one normal miss: nobody has made an agent since.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT')
        return { agents: new Map(), marks: new Map(), movedLeft: new Map() };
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
   * For a mark the file's wins unless this copy's is newer, and a mark the file
   * no longer holds is gone (cleared or removed with its agent).
   *
   * @returns `false` when the file cannot be read, which closes the record.
   */
  private mergeFromDisk(): boolean {
    const onDisk = this.readFile();
    if (!onDisk) return false;
    for (const [agentId, theirs] of onDisk.agents) {
      const mine = this.agents.get(agentId);
      if (!mine) this.agents.set(agentId, theirs);
      else if (theirs.removed && !mine.removed)
        this.agents.set(agentId, { ...mine, removed: true });
    }
    this.marks = newestOf(onDisk.marks, this.marks);
    this.movedLeft = newestOf(onDisk.movedLeft, this.movedLeft);
    this.prompt = onDisk.prompt ?? this.prompt;
    return true;
  }

  /** Write the record, flushed before the rename; `false` when the write failed, which also closes the record. */
  private save(): boolean {
    const tmp = `${this.deps.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
      const body: RecordFile = {
        version: 1,
        agents: Object.fromEntries(this.agents),
        marks: Object.fromEntries(this.marks),
        ...(this.prompt ? { prompt: this.prompt } : {}),
        movedLeft: Object.fromEntries(this.movedLeft),
      };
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
    // A person's mark, and a moved notice they left, go with the agent: one that comes back starts over.
    const leftGone = this.movedLeft.delete(agentId);
    const hadMark = this.marks.delete(agentId) || leftGone;
    if (!entry || entry.removed) {
      if (hadMark) this.save();
      return;
    }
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
   * Whether the owner made this agent: a person marked it, a person made it,
   * or an agent that passes this same test made it, all the way up. At every
   * link a person's mark decides first: `unmarked` is "not owner-made", and
   * `marked` is "owner-made" while the registry still has the agent in the
   * folder it was marked in. Otherwise the link must have an entry, not be
   * removed, and still be where the registry has it in the folder it was made
   * in. A missing link, a removed or moved link, a loop, or an unreadable
   * record answers `false`.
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
      const mark = this.marks.get(id);
      if (mark?.state === 'unmarked') return false;
      if (mark?.state === 'marked' && this.deps.agentAt(mark.folder)?.id === id) return true;
      const entry = this.agents.get(id);
      if (!entry || entry.removed) return false;
      if (this.deps.agentAt(entry.folder)?.id !== id) return false;
      if (entry.madeBy === 'person' || entry.madeBy === 'dorkos') return true;
      if (entry.madeBy !== 'agent' || !entry.creator) return false;
      id = entry.creator;
    }
  }

  /**
   * A person's mark on one agent, if any.
   *
   * @param agentId - The agent.
   */
  markOf(agentId: string): OwnerMadeMark | undefined {
    return this.broken ? undefined : this.marks.get(agentId);
  }

  /**
   * Who a creation path recorded as making this agent, if one did and it was
   * not removed since. Where the agent came from, as only the server wrote it.
   *
   * @param agentId - The agent.
   */
  madeByOf(agentId: string): Entry['madeBy'] | undefined {
    if (this.broken) return undefined;
    const entry = this.agents.get(agentId);
    return entry && !entry.removed ? entry.madeBy : undefined;
  }

  /**
   * How many agents this agent made that are still recorded: the ones an
   * unmark of it would also stop counting.
   *
   * @param agentId - The agent.
   */
  madeCountOf(agentId: string): number {
    if (this.broken) return 0;
    let count = 0;
    for (const entry of this.agents.values()) {
      if (entry.madeBy === 'agent' && entry.creator === agentId && !entry.removed) count += 1;
    }
    return count;
  }

  /**
   * Set, change or clear a person's mark on one agent. Only the person-only
   * write path (`owner-made-writes.ts`) calls it; it never touches a creation
   * entry. Writes one audit row when the mark changed.
   *
   * @param agentId - The agent.
   * @param state - `marked`, `unmarked`, or `null` to clear the mark.
   * @param folder - The folder the registry has the agent in now; required to set a mark.
   * @returns Whether the record now holds what was asked (`false` when it could not be written).
   */
  setMark(agentId: string, state: OwnerMadeMarkState | null, folder: string | undefined): boolean {
    if (this.broken || !this.mergeFromDisk()) return false;
    const before = this.marks.get(agentId);
    if (state === null) {
      if (!before) return true;
      this.marks.delete(agentId);
    } else {
      if (folder === undefined) return false;
      if (before?.state === state && before.folder === folder) return true;
      this.marks.set(agentId, { state, folder, at: new Date().toISOString() });
    }
    // A new word on the agent starts over: a later move asks again.
    this.movedLeft.delete(agentId);
    if (!this.save()) return false;
    this.deps.audit?.({
      action: 'agent.owner_made',
      operation: 'modify',
      target: { type: 'agent', id: agentId },
      outcome: 'ok',
      change: [{ field: 'mark', before: before?.state ?? null, after: state }],
      summary:
        state === 'marked'
          ? 'A person marked an agent as one they made'
          : state === 'unmarked'
            ? 'A person marked an agent as one they did not make'
            : 'A person cleared their mark on an agent',
    });
    return true;
  }

  /**
   * The folder a person left this moved agent's notice in, if they did. The
   * notice stays away only while the agent is still in that folder.
   *
   * @param agentId - The agent.
   */
  movedLeftIn(agentId: string): string | undefined {
    return this.broken ? undefined : this.movedLeft.get(agentId)?.folder;
  }

  /**
   * A person left a moved agent as it is. It changes no mark, so it writes no
   * audit row; it only keeps the notice away until the agent moves again.
   *
   * @param agentId - The agent.
   * @param folder - The folder the registry has it in now.
   * @returns Whether it was written.
   */
  leaveMoved(agentId: string, folder: string): boolean {
    if (this.broken || !this.mergeFromDisk()) return false;
    this.movedLeft.set(agentId, { folder, at: new Date().toISOString() });
    return this.save();
  }

  /** The one-time question's answer, once a person gave one. */
  promptAnswer(): OwnerMadePromptAnswer | undefined {
    return this.broken ? undefined : this.prompt;
  }

  /**
   * Record the answer to the one-time "which of these agents did you make?"
   * question, with one `agent.owner_made_confirmed` audit row (the row W4's
   * measuring window starts from). Each agent it marked has its own row.
   *
   * @param answer - Confirmed or dismissed.
   * @param marked - How many agents the confirm marked.
   * @returns Whether it was written.
   */
  answerPrompt(answer: OwnerMadePromptAnswer['answer'], marked: number): boolean {
    if (this.broken || !this.mergeFromDisk()) return false;
    this.prompt = { answer, at: new Date().toISOString() };
    if (!this.save()) return false;
    this.deps.audit?.({
      action: 'agent.owner_made_confirmed',
      operation: 'modify',
      target: { type: 'permissions', id: 'owner-made' },
      outcome: 'ok',
      change: [
        { field: 'answer', before: null, after: answer },
        { field: 'marked', before: null, after: marked },
      ],
      summary:
        answer === 'confirmed'
          ? `A person confirmed which agents they made (${marked} marked)`
          : 'A person dismissed the question of which agents they made',
    });
    return true;
  }
}
