/**
 * The one place an agent's nickname is decided and written (DOR-3065).
 *
 * A nickname names an agent's Block Buddy, and the buddy is drawn from it. It is
 * decided once and stored in the agent's `agent.json`, so the face never moves
 * when the word lists behind the names change. A new agent gets it as its
 * manifest is built ({@link AgentNicknames.mint}); an agent made before the field
 * existed gets it the first time a face is needed ({@link AgentNicknames.ensure}).
 *
 * This package owns when a name is written and that it is written once. How a
 * name is made comes from the host as a {@link NicknameNamer}, so the mesh knows
 * nothing about buddies.
 *
 * @module mesh/agent-nicknames
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { foldAgentId } from '@dorkos/shared/agent-id-fold';
import { MANIFEST_DIR, MANIFEST_FILE } from '@dorkos/shared/manifest';
import { AgentManifestSchema } from '@dorkos/shared/mesh-schemas';
import type { AgentRegistry, AgentRegistryEntry } from './agent-registry.js';
import { patchJsonFile } from './agent-id-write-back.js';

/** How the host makes names. */
export interface NicknameNamer {
  /** The name an agent id draws, before any clash is settled. */
  baseFor(agentId: string): string;
  /** `base` as the nth agent to draw it wears it: the 1st plain, the 2nd " II". */
  withSuffix(base: string, n: number): string;
  /** The form two names are compared in, so case and spacing never tell them apart. */
  normalize(nickname: string): string;
  /** The highest `n` {@link withSuffix} takes. */
  readonly maxSuffix: number;
}

/** What a nickname is planned from. */
export interface NicknameCandidate {
  readonly id: string;
  /** When the agent was created, which is the order clashes are settled in. */
  readonly registeredAt: string;
  /** The stored nickname, when it has one. */
  readonly nickname?: string;
}

/** What {@link AgentNicknames} needs from its host. */
export interface AgentNicknamesOptions {
  registry: AgentRegistry;
  namer: NicknameNamer;
  /** Whether faces are in use, read each time: off means existing agents' files are left alone. */
  enabled: () => boolean;
  logger: import('@dorkos/shared/logger').Logger;
}

/** How long a file that could not be written waits before it is tried again. */
const RETRY_AFTER_MS = 5 * 60 * 1000;

/** How long a read waits for names before it answers without the late ones. */
const WAIT_AT_MOST_MS = 2000;

/**
 * Settle a nickname for every agent that has none. A stored name is never
 * changed and never given out again; the rest are settled oldest first, each
 * taking the first form of its name nobody has.
 *
 * @param agents - Every agent on this computer.
 * @param namer - How names are made.
 * @returns A nickname per agent that had none. An agent is left out when every
 *   form of its name is taken.
 */
function planNicknames(
  agents: readonly NicknameCandidate[],
  namer: NicknameNamer
): Map<string, string> {
  const taken = new Set<string>();
  for (const { nickname } of agents) if (nickname) taken.add(namer.normalize(nickname));
  const unnamed = agents
    .filter((agent) => !agent.nickname)
    .sort((a, b) => compare(a.registeredAt, b.registeredAt) || compare(a.id, b.id));
  const planned = new Map<string, string>();
  for (const { id } of unnamed) {
    const base = namer.baseFor(id);
    for (let n = 1; n <= namer.maxSuffix; n += 1) {
      const nickname = namer.withSuffix(base, n);
      const key = namer.normalize(nickname);
      if (taken.has(key)) continue;
      taken.add(key);
      planned.set(id, nickname);
      break;
    }
  }
  return planned;
}

/** Order two strings by code unit, the same on every computer. */
function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Decides nicknames and writes each one once. One per registry. */
export class AgentNicknames {
  /** Names given to agents whose row is not written yet, so two creations never share one. */
  private readonly minted = new Map<string, NicknameCandidate>();
  /** Agents whose file could not be written, and when to try again. */
  private readonly retryAt = new Map<string, number>();
  /** The pass under way, shared by every caller that arrives while it runs. */
  private running: Promise<void> | undefined;

  /**
   * Hold the registry and the namer; nothing is read until a name is needed.
   *
   * @param options - The registry, the namer, the switch and a logger.
   */
  constructor(private readonly options: AgentNicknamesOptions) {}

  /**
   * The nickname for an agent being created, for its manifest to be written
   * with. Agents that still have none keep the name they would get, so a new
   * agent never takes it from an older one.
   *
   * @param agentId - The new agent's id.
   * @returns The nickname, or `undefined` when it cannot have one. A name is
   *   never a reason to fail a creation.
   */
  mint(agentId: string): string | undefined {
    try {
      const rows = this.candidates();
      const candidate = { id: agentId, registeredAt: new Date().toISOString() };
      const nickname = planNicknames([...rows, candidate], this.options.namer).get(agentId);
      if (nickname) this.minted.set(agentId, { ...candidate, nickname });
      return nickname;
    } catch (err) {
      this.options.logger.warn('[mesh] could not name a new agent', { agentId, err });
      return undefined;
    }
  }

  /**
   * Give every reachable agent without a nickname one, and wait until each is in
   * its file, or until {@link WAIT_AT_MOST_MS} is up and the writes go on behind
   * the answer. Safe to call on every read: it does nothing when all have one,
   * and callers that overlap share one pass. Never throws.
   */
  async ensure(): Promise<void> {
    if (!this.options.enabled()) return;
    this.running ??= this.writeMissing()
      .catch((err: unknown) => {
        this.options.logger.warn('[mesh] could not give agents their nicknames', { err });
      })
      .finally(() => {
        this.running = undefined;
      });
    let timer: NodeJS.Timeout | undefined;
    const waitedEnough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, WAIT_AT_MOST_MS);
    });
    await Promise.race([this.running, waitedEnough]);
    clearTimeout(timer);
  }

  /** One pass: plan for everybody, write for those who are due. */
  private async writeMissing(): Promise<void> {
    const { registry, namer, logger } = this.options;
    const now = Date.now();
    const unreachable = new Set(registry.listUnreachable().map((entry) => entry.id));
    const due = registry
      .list()
      .filter(
        (entry) =>
          !entry.nickname && !unreachable.has(entry.id) && (this.retryAt.get(entry.id) ?? 0) <= now
      )
      .sort((a, b) => compare(a.registeredAt, b.registeredAt) || compare(a.id, b.id));
    for (const entry of due) {
      // Planned again for each agent: a write is awaited in between, and an agent
      // created meanwhile, or a name found in a file, is taken from then on.
      const nickname = planNicknames(this.candidates(), namer).get(entry.id);
      if (!nickname) {
        this.retryAt.set(entry.id, now + RETRY_AFTER_MS);
        logger.warn('[mesh] every form of an agent’s nickname is taken', { agentId: entry.id });
        continue;
      }
      await this.write(entry, nickname);
    }
  }

  /** Store one agent's nickname, keeping the one its file already holds. */
  private async write(entry: AgentRegistryEntry, nickname: string): Promise<void> {
    try {
      const stored = await writeNickname(entry, nickname, (held) => this.isFree(entry.id, held));
      if (stored) {
        this.options.registry.update(entry.id, { nickname: stored });
        this.retryAt.delete(entry.id);
        return;
      }
    } catch (err) {
      this.options.logger.warn('[mesh] could not write an agent’s nickname', {
        agentId: entry.id,
        err,
      });
    }
    this.retryAt.set(entry.id, Date.now() + RETRY_AFTER_MS);
  }

  /** Whether an agent's row may take this nickname, so no other agent's holds it. */
  private isFree(agentId: string, nickname: string): boolean {
    return this.options.registry.ownNickname(agentId, nickname) === nickname;
  }

  /** Every registered agent, and those named here whose row is still to come. */
  private candidates(): NicknameCandidate[] {
    const rows = this.options.registry.list();
    for (const row of rows) this.minted.delete(row.id);
    return [...rows, ...this.minted.values()];
  }
}

/**
 * Write a nickname into an agent's `agent.json`, unless it has one it may keep.
 * The rest of the file stays byte for byte as it was.
 *
 * @param agent - The agent's id and folder.
 * @param nickname - The name to store.
 * @param mayKeep - Whether the nickname the file already holds stays.
 * @returns The nickname the file holds now, or `undefined` when the file is not
 *   this agent's.
 */
export async function writeNickname(
  agent: Pick<AgentRegistryEntry, 'id' | 'projectPath'>,
  nickname: string,
  mayKeep: (stored: string) => boolean
): Promise<string | undefined> {
  const file = path.join(agent.projectPath, MANIFEST_DIR, MANIFEST_FILE);
  const raw = JSON.parse(await fs.readFile(file, 'utf-8')) as Record<string, unknown> | null;
  // Another agent's file (a branch switch swapped it) is not this one's to name.
  if (typeof raw?.id !== 'string') return undefined;
  if (raw.id !== agent.id && foldAgentId(raw.id) !== agent.id) return undefined;
  // Read through the manifest's own rule: a value it would drop is no nickname,
  // and is written over.
  const stored = AgentManifestSchema.shape.nickname.parse(raw.nickname);
  if (stored && mayKeep(stored)) return stored;
  await patchJsonFile(file, { set: { nickname }, addAfter: 'icon' });
  return nickname;
}
