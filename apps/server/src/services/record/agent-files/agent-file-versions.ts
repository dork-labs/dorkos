/**
 * The versions DorkOS has seen of each agent's own instruction files, and what each carries
 * (`agent_file_versions`).
 *
 * - **A new version carries what its editors carried, and what the version before it carried.** An
 *   edit on top of a version that carries something still holds that version's words.
 * - **A version that comes back is the same version.** It carries what was recorded of it, so a file
 *   put back to a version that carries nothing carries nothing. One whose change nobody could be
 *   named for says nothing of itself: it also carries what the version it replaces carried.
 * - **The history stays with the folder.** An agent registered there under another id takes on the
 *   folder's versions, and goes on from the one its file was at ({@link AgentFileVersions.follow}).
 * - **A person clears a version** ({@link AgentFileVersions.clear}); later versions built on it
 *   start clean. Nothing here is reachable by an agent.
 *
 * @module services/record/agent-files/agent-file-versions
 */
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { agentFileVersions, and, eq, ne, type AgentFileVersionRow, type Db } from '@dorkos/db';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { mergeTeammateOrigins } from '@dorkos/shared/permission-semantics';

/** The files watched, by the name people know them by. */
export type AgentFileName = 'HEARTBEAT.md' | 'SOUL.md' | 'AGENTS.md' | 'CLAUDE.md';

/** What one chat carried into a version, stored as a chat message stores its sender's bound. */
export interface FileMark {
  /** The sender's bound (`senderCeilingJson`). */
  ceilingJson: string;
  /** The home of the agent whose chat it was. */
  fromAgentPath?: string;
  /** The chat. */
  sessionId?: string;
  /** When its words first came into the file, as an ISO time. */
  at?: string;
}

/** Who changed a file; `baseline` for the text it held when DorkOS first looked. */
export type FileChangedBy = 'agent' | 'person' | 'dorkos' | 'baseline' | 'unknown';

/** One version, as readers see it. */
export interface AgentFileVersion {
  id: string;
  agentId: string;
  file: AgentFileName;
  contentHash: string;
  /** What it carries now: none once a person cleared it. */
  marks: readonly FileMark[];
  auditId: string | null;
}

/** Who made a new version, and what their chats carried. */
export interface VersionEditors {
  changedBy: FileChangedBy;
  sessionId?: string;
  marks: readonly FileMark[];
}

/** What seeing a file's text found. */
export interface SeenVersion {
  version: AgentFileVersion;
  /** `same` as last time, `first` ever seen, `new`, or `back` to an earlier one. */
  change: 'same' | 'first' | 'new' | 'back';
}

/** Past this many, a version keeps one hold that names no source, and every teammate's chain. */
const MAX_MARKS = 20;
/** A hold that names no source, in the shape a chat message stores (`chat-message-ceiling.ts`). */
export const UNNAMED_HOLD: FileMark = { ceilingJson: JSON.stringify([{ carriedOutsider: true }]) };

/**
 * The hash a version is known by.
 *
 * @param text - The whole file.
 */
export function hashFileText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** A folder by its real path, so one folder has one name; as spelled when it is not there. */
function realHome(home: string): string {
  try {
    return realpathSync.native(home);
  } catch {
    return home;
  }
}

/** The bounds a mark stores, or none when it cannot be read. */
function boundsIn(mark: FileMark): readonly Partial<TurnPermissionLevel>[] {
  try {
    const stored = JSON.parse(mark.ceilingJson) as unknown;
    return (Array.isArray(stored) ? stored : [stored]).filter(
      (bound) => typeof bound === 'object' && bound !== null
    ) as Partial<TurnPermissionLevel>[];
  } catch {
    return [];
  }
}

/** Many marks as one: a hold that names no source, beside every teammate's chain they carry. */
function asOneHold(marks: readonly FileMark[]): FileMark {
  const chains = marks.flatMap(boundsIn).filter((bound) => Array.isArray(bound.teammate));
  const teammate = chains.reduce<TurnPermissionLevel['teammate']>(
    (all, chain) => mergeTeammateOrigins(all, chain.teammate),
    undefined
  );
  const { sessionId, at } = marks.at(-1)!;
  const chain = teammate === undefined ? [] : [{ ...chains[0], teammate }];
  return {
    ceilingJson: JSON.stringify([...chain, { carriedOutsider: true }]),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(at === undefined ? {} : { at }),
  };
}

/**
 * Each mark once, whichever chats brought it, by its oldest, which comes last; too many to keep
 * become one hold.
 */
function joined(marks: readonly FileMark[]): readonly FileMark[] {
  const unique = new Map(
    marks.map((mark) => [JSON.stringify([mark.ceilingJson, mark.fromAgentPath]), mark])
  );
  const kept = [...unique.values()];
  return kept.length > MAX_MARKS ? [asOneHold(kept)] : kept;
}

/** A stored row as a version. What cannot be read back is kept as a hold, never as nothing. */
function versionOf(row: AgentFileVersionRow): AgentFileVersion {
  let marks: readonly FileMark[] = [];
  if (row.clearedAt === null) {
    try {
      marks = JSON.parse(row.marksJson) as FileMark[];
    } catch {
      marks = [UNNAMED_HOLD];
    }
  }
  return {
    id: row.id,
    agentId: row.agentId,
    file: row.file as AgentFileName,
    contentHash: row.contentHash,
    marks,
    auditId: row.auditId,
  };
}

/** The stored versions. */
export class AgentFileVersions {
  /** The current versions that carry something, read once and dropped on every write. */
  private carrying: readonly AgentFileVersion[] | undefined;

  /**
   * Over one database.
   *
   * @param db - The database.
   * @param now - The clock, as an ISO time.
   */
  constructor(
    private readonly db: Db,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  /**
   * The version a file held when it was last seen, or `undefined` for one never seen.
   *
   * @param agentId - The agent.
   * @param file - Which file.
   */
  current(agentId: string, file: AgentFileName): AgentFileVersion | undefined {
    const row = this.db
      .select()
      .from(agentFileVersions)
      .where(and(this.of(agentId, file), eq(agentFileVersions.current, 1)))
      .get();
    return row && versionOf(row);
  }

  /** Every current version that carries something. */
  allCarrying(): readonly AgentFileVersion[] {
    this.carrying ??= this.db
      .select()
      .from(agentFileVersions)
      .where(eq(agentFileVersions.current, 1))
      .all()
      .map(versionOf)
      .filter((version) => version.marks.length > 0);
    return this.carrying;
  }

  /** Whether nothing was ever stored. */
  isEmpty(): boolean {
    return this.db.select().from(agentFileVersions).limit(1).get() === undefined;
  }

  /**
   * Whether any file of this agent was seen in this folder, with its history still there.
   *
   * @param agent - The agent and its folder.
   */
  knows(agent: { id: string; home: string }): boolean {
    const here = and(
      eq(agentFileVersions.agentId, agent.id),
      eq(agentFileVersions.home, realHome(agent.home))
    );
    return this.db.select().from(agentFileVersions).where(here).limit(1).get() !== undefined;
  }

  /**
   * Take on the versions this folder's file had, whichever agent id it was seen under, and go on
   * from the one it was last at.
   * Called when an agent is first looked at, and when its folder changed.
   *
   * @param agent - The agent and its folder.
   * @param file - Which file.
   */
  follow(agent: { id: string; home: string }, file: AgentFileName): void {
    const home = realHome(agent.home);
    this.carrying = undefined;
    this.db.transaction((tx) => {
      const mine = and(this.of(agent.id, file), eq(agentFileVersions.current, 1));
      const others = and(
        eq(agentFileVersions.home, home),
        eq(agentFileVersions.file, file),
        ne(agentFileVersions.agentId, agent.id)
      );
      // The current one last, so it is the one gone on from.
      const left = tx
        .select()
        .from(agentFileVersions)
        .where(others)
        .orderBy(agentFileVersions.current)
        .all();
      for (const last of left) {
        const isCurrent = last.current === 1;
        const own = isCurrent ? tx.select().from(agentFileVersions).where(mine).get() : undefined;
        const same = tx
          .select()
          .from(agentFileVersions)
          .where(and(this.of(agent.id, file), eq(agentFileVersions.contentHash, last.contentHash)))
          .get();
        // One it has no history for is taken whole, a person's clearing included.
        const marks = [last, same, own].flatMap((row) => (row ? versionOf(row).marks : []));
        const merged =
          own || same
            ? {
                marksJson: JSON.stringify(joined(marks)),
                ...(marks.length > 0 ? { clearedAt: null } : {}),
              }
            : {};
        if (isCurrent) tx.update(agentFileVersions).set({ current: 0 }).where(mine).run();
        if (same) {
          tx.update(agentFileVersions)
            .set({ ...merged, ...(isCurrent ? { current: 1 } : {}) })
            .where(eq(agentFileVersions.id, same.id))
            .run();
        } else {
          tx.insert(agentFileVersions)
            .values({ ...last, ...merged, id: randomUUID(), agentId: agent.id })
            .run();
        }
      }
      // The folder is this agent's now; another that moved away is given its new one when seen there.
      tx.update(agentFileVersions).set({ home: null }).where(others).run();
      tx.update(agentFileVersions).set({ home }).where(this.of(agent.id, file)).run();
    });
  }

  /**
   * Note the text a file holds now.
   *
   * @param agent - The agent and its folder.
   * @param file - Which file.
   * @param contentHash - The text's hash.
   * @param editors - Who changed it, asked only when the version is one never seen before.
   */
  see(
    agent: { id: string; home: string },
    file: AgentFileName,
    contentHash: string,
    editors: () => VersionEditors
  ): SeenVersion {
    const agentId = agent.id;
    const before = this.current(agentId, file);
    if (before?.contentHash === contentHash) return { version: before, change: 'same' };
    const known = this.db
      .select()
      .from(agentFileVersions)
      .where(and(this.of(agentId, file), eq(agentFileVersions.contentHash, contentHash)))
      .get();
    // Asked before the write, so a throw leaves the file as it was last seen.
    const by = known ? undefined : editors();
    this.carrying = undefined;
    return this.db.transaction((tx): SeenVersion => {
      tx.update(agentFileVersions)
        .set({ current: 0 })
        .where(and(this.of(agentId, file), eq(agentFileVersions.current, 1)))
        .run();
      if (known) {
        const own = versionOf(known).marks;
        const unclaimed = known.changedBy === 'unknown' && known.clearedAt === null;
        const marks = unclaimed ? joined([...own, ...(before?.marks ?? [])]) : own;
        // A cleared version keeps what it was cleared of.
        const marksJson = unclaimed ? JSON.stringify(marks) : known.marksJson;
        tx.update(agentFileVersions)
          .set({ current: 1, marksJson })
          .where(eq(agentFileVersions.id, known.id))
          .run();
        return { version: versionOf({ ...known, marksJson, current: 1 }), change: 'back' };
      }
      // Text DorkOS itself ships holds nobody else's words, whoever put it there.
      const inherited = by!.changedBy === 'dorkos' ? [] : (before?.marks ?? []);
      const row: AgentFileVersionRow = {
        id: randomUUID(),
        agentId,
        home: realHome(agent.home),
        file,
        contentHash,
        marksJson: JSON.stringify(
          joined([...by!.marks.map((mark) => ({ ...mark, at: this.now() })), ...inherited])
        ),
        changedBy: by!.changedBy,
        sessionId: by!.sessionId ?? null,
        auditId: null,
        current: 1,
        firstSeenAt: this.now(),
        clearedAt: null,
      };
      tx.insert(agentFileVersions).values(row).run();
      return { version: versionOf(row), change: before ? 'new' : 'first' };
    });
  }

  /**
   * Link a version to the audit row that recorded it.
   *
   * @param id - The version.
   * @param auditId - The audit row.
   */
  recorded(id: string, auditId: string | undefined): void {
    if (auditId === undefined) return;
    this.db.update(agentFileVersions).set({ auditId }).where(eq(agentFileVersions.id, id)).run();
    this.carrying = undefined;
  }

  /**
   * Clear what a file's current version carries. Only a person's door calls this.
   *
   * @param agentId - The agent.
   * @param file - Which file.
   * @param contentHash - The version the person saw.
   * @returns False when the file no longer holds that version.
   */
  clear(agentId: string, file: AgentFileName, contentHash: string): boolean {
    const now = this.current(agentId, file);
    if (now?.contentHash !== contentHash) return false;
    this.db
      .update(agentFileVersions)
      .set({ clearedAt: this.now() })
      .where(eq(agentFileVersions.id, now.id))
      .run();
    this.carrying = undefined;
    return true;
  }

  /** The rows of one file of one agent. */
  private of(agentId: string, file: AgentFileName) {
    return and(eq(agentFileVersions.agentId, agentId), eq(agentFileVersions.file, file));
  }
}
