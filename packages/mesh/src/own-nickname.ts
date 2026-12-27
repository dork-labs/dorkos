/**
 * One nickname, one agent (DOR-3065). An agent's Block Buddy is drawn from its
 * nickname, so the registry keeps each nickname to a single agent.
 *
 * Every registry write asks here before it stores a nickname, and goes on
 * whatever the answer.
 *
 * @module mesh/own-nickname
 */
import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { agents, type Db } from '@dorkos/db';
import type { NicknameNamer } from './agent-nicknames.js';

/** What {@link OwnNicknames} needs from its host. */
export interface OwnNicknamesOptions {
  /** Its normal form is empty for a nickname that draws nothing. */
  namer: NicknameNamer;
  logger: import('@dorkos/shared/logger').Logger;
}

/** Decides which agent holds a nickname. One per registry. */
export class OwnNicknames {
  /** Clashes already logged: the reconciler meets the same one every five minutes. */
  private readonly logged = new Set<string>();

  /**
   * Hold the database; nothing is read until a nickname is compared.
   *
   * @param db - The database the registry writes to.
   * @param options - How nicknames are compared, and a logger.
   */
  constructor(
    private readonly db: Db,
    private readonly options: OwnNicknamesOptions
  ) {}

  /**
   * The nickname an agent's row takes.
   *
   * @param agentId - The agent being written.
   * @param wanted - The nickname its file or caller asks for, if any.
   * @param stored - The nickname its row holds now, if any.
   * @returns `wanted` when it is free, else `stored`, else `undefined`.
   */
  settle(
    agentId: string,
    wanted: string | undefined,
    stored: string | undefined
  ): string | undefined {
    if (!wanted || wanted === stored) return stored;
    const form = this.options.namer.normalize(wanted);
    // Nothing to draw, or the face it already has, spelled another way.
    if (!form || (stored && form === this.options.namer.normalize(stored))) return wanted;
    const holder = this.db
      .select({ id: agents.id, nickname: agents.nickname })
      .from(agents)
      .where(and(ne(agents.id, agentId), isNotNull(agents.nickname)))
      .all()
      .find((row) => this.options.namer.normalize(row.nickname ?? '') === form);
    if (!holder) return wanted;
    this.report(agentId, holder.id);
    return stored;
  }

  /**
   * Settle the stored nicknames, once, as the registry opens. A name goes to the
   * agent whose id makes it, else the earliest registered, then the lower id.
   */
  settleStored(): void {
    const rows = this.db
      .select({ id: agents.id, nickname: agents.nickname })
      .from(agents)
      .where(isNotNull(agents.nickname))
      .orderBy(agents.registeredAt, agents.id)
      .all();
    const sharers = new Map<string, string[]>();
    for (const { id, nickname } of rows) {
      const form = this.options.namer.normalize(nickname ?? '');
      if (form) sharers.set(form, [...(sharers.get(form) ?? []), id]);
    }
    for (const [form, ids] of sharers) {
      if (ids.length < 2) continue;
      const holder = ids.find((id) => this.makes(id, form)) ?? ids[0];
      for (const id of ids) {
        if (id === holder) continue;
        this.db.update(agents).set({ nickname: null }).where(eq(agents.id, id)).run();
        this.report(id, holder);
      }
    }
  }

  /** Whether an agent's id makes this name, plain or with a clash suffix. */
  private makes(agentId: string, form: string): boolean {
    const { baseFor, withSuffix, normalize, maxSuffix } = this.options.namer;
    const base = baseFor(agentId);
    for (let n = 1; n <= maxSuffix; n += 1) {
      if (normalize(withSuffix(base, n)) === form) return true;
    }
    return false;
  }

  private report(agentId: string, holderId: string): void {
    const key = `${agentId} ${holderId}`;
    if (this.logged.has(key)) return;
    this.logged.add(key);
    this.options.logger.info('[mesh] kept an agent’s own nickname', {
      agentId: holderId,
      askedBy: agentId,
    });
  }
}
