/**
 * When memory tidies run: one queue, three triggers, and the gates in front.
 *
 * - **Nightly**: each agent gets a slot between 02:00 and 05:00 local, spread by
 *   its id. A busy agent waits in the queue and is retried on every tick until
 *   it is idle.
 * - **High-water**: `memory_write` asks when a save leaves memory 85% full or
 *   spills into the inbox.
 * - **Manual**: the agent's Memory page ("Tidy now").
 *
 * At most one tidy is queued per agent, and one runs at a time on this
 * computer. A tidy never runs while the agent has a turn going, never twice in
 * two hours (unless asked by hand), never on memory unchanged since the last
 * one, and never on an account over 80% of its usage.
 *
 * @module server/services/memory/tidy/tidy-service
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';

import { resolveMemoryFile, resolveNoteFile } from '@dorkos/memory';
import { MEMORY_INBOX_NOTE, type MemoryTidyMode } from '@dorkos/shared/memory-tidy';

import { logger } from '../../../lib/logger.js';
import { runMemoryTidy, type TidyAgent, type TidyModel } from './tidy-run.js';
import type { MemoryTidyRequester, MemoryTidyTrigger } from './tidy-requests.js';

/** How often the queue and the nightly slots are checked. */
const TICK_MS = 15 * 60_000;

/** The shortest gap between two tidies of one agent, unless asked by hand. */
const MIN_GAP_MS = 2 * 60 * 60_000;

/** One agent, as the tidy needs it. */
export interface TidyServiceAgent extends TidyAgent {
  /** The agent's own setting, or `undefined` to take the default. */
  mode?: MemoryTidyMode;
  /** Only Claude Code agents can be tidied in v1: the model call runs there. */
  runtime?: string;
}

/** What the tidy service reads from the rest of the server. */
export interface MemoryTidyServiceDeps {
  agents(): TidyServiceAgent[];
  agentByPath(agentPath: string): TidyServiceAgent | undefined;
  /** Whether the agent has a turn running in any chat. */
  isBusy(agentId: string): boolean;
  /** Whether the agent's account is over 80% of its usage. */
  accountBusy(agent: TidyServiceAgent): boolean;
  model: TidyModel;
  /** The mode for an agent with no setting of its own. */
  defaultMode: MemoryTidyMode;
  now?: () => Date;
}

/** The tidy service: a requester, plus start, stop and a way to drain now. */
export interface MemoryTidyService extends MemoryTidyRequester {
  start(): void;
  stop(): void;
  /** Run what is queued and may run now. Resolves when the queue is idle; never rejects. */
  drain(): Promise<void>;
  /** Whether a tidy is queued or running for this agent: true until its write is done. */
  isPending(agentPath: string): boolean;
  /** The mode an agent runs in, and whether it is the default. */
  modeOf(agent: TidyServiceAgent): { mode: MemoryTidyMode; inherited: boolean };
}

/**
 * Build the tidy service.
 *
 * @param deps - Its reads and the model call.
 */
export function createMemoryTidyService(deps: MemoryTidyServiceDeps): MemoryTidyService {
  const now = deps.now ?? (() => new Date());
  const queue = new Map<string, MemoryTidyTrigger>();
  // Taken off the queue but not finished, so the page says "queued" until the write is done.
  const running = new Set<string>();
  const last = new Map<string, { at: number; hash: string }>();
  const nightlyDone = new Map<string, string>();
  let draining: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  const modeOf = (agent: TidyServiceAgent) =>
    agent.mode
      ? { mode: agent.mode, inherited: false }
      : { mode: deps.defaultMode, inherited: true };

  // The two-hour gap (skipped while notes wait in the inbox) and the account's usage.
  const mayRunSoon = (agent: TidyServiceAgent): boolean => {
    const previous = last.get(agent.path);
    const recent = previous && now().getTime() - previous.at < MIN_GAP_MS;
    if (recent && !existsSync(resolveNoteFile(agent.path, MEMORY_INBOX_NOTE))) return false;
    return !deps.accountBusy(agent);
  };

  // True only when the queued tidy will change memory: a dry run is queued and
  // runs, but a save must not tell the agent a tidy will fold its note in.
  const request = (agentPath: string, trigger: MemoryTidyTrigger): boolean => {
    const agent = deps.agentByPath(agentPath);
    if (!agent || agent.runtime !== 'claude-code') return false;
    const { mode } = modeOf(agent);
    if (mode === 'off') return false;
    // The gates a queued request would be dropped at, checked now, so a save never
    // tells the agent "a tidy is queued" when none will run.
    if (trigger !== 'manual' && !mayRunSoon(agent)) return false;
    // A hand request wins over a queued automatic one; nothing else replaces it.
    if (queue.get(agent.path) !== 'manual') queue.set(agent.path, trigger);
    void drain();
    return mode === 'on';
  };

  let again = false;
  const drain = (): Promise<void> => {
    // A request that lands mid-drain runs right after it, not at the next tick.
    if (draining) {
      again = true;
      return draining;
    }
    draining = runQueue()
      .catch((err: unknown) => logger.warn('[memory-tidy] the queue failed: %s', String(err)))
      .finally(() => {
        draining = null;
        if (again) {
          again = false;
          void drain();
        }
      });
    return draining;
  };

  const runQueue = async (): Promise<void> => {
    for (const [agentPath, trigger] of [...queue]) {
      // One agent's failure is logged and the queue moves on: a drain never rejects.
      try {
        await runOne(agentPath, trigger);
      } catch (err) {
        // Dropped, not retried each tick: the next trigger queues it again.
        queue.delete(agentPath);
        logger.warn('[memory-tidy] %s failed: %s', agentPath, String(err));
      } finally {
        running.delete(agentPath);
      }
    }
  };

  const runOne = async (agentPath: string, trigger: MemoryTidyTrigger): Promise<void> => {
    const agent = deps.agentByPath(agentPath);
    const mode = agent ? modeOf(agent).mode : 'off';
    if (!agent || mode === 'off') {
      queue.delete(agentPath);
      return;
    }
    // A busy agent keeps its place, and the next tick tries again.
    if (deps.isBusy(agent.id)) return;
    running.add(agentPath);
    queue.delete(agentPath);
    const hash = await memoryHash(agent.path);
    const previous = last.get(agent.path);
    if (trigger !== 'manual') {
      const recent = previous && now().getTime() - previous.at < MIN_GAP_MS;
      if (recent && !(await hasInbox(agent.path))) return;
      if (previous && previous.hash === hash) return;
      if (deps.accountBusy(agent)) return;
    }
    const run = await runMemoryTidy(agent, trigger, mode === 'dry-run', deps.model);
    // After a tidy, the hash of what it wrote, so the next gate sees "unchanged".
    const after = run.outcome === 'tidied' ? await memoryHash(agent.path) : hash;
    last.set(agent.path, { at: now().getTime(), hash: after });
    logger.info('[memory-tidy] %s %s: %s', agent.id, run.outcome, run.summary);
  };

  const tick = (): void => {
    const at = now();
    const minutes = at.getHours() * 60 + at.getMinutes();
    const day = at.toDateString();
    for (const agent of deps.agents()) {
      if (modeOf(agent).mode === 'off' || nightlyDone.get(agent.path) === day) continue;
      // 02:00 to 05:00, spread by the agent's id; the slot holds until 08:00.
      if (minutes >= nightlySlot(agent.id) && minutes < 8 * 60) {
        nightlyDone.set(agent.path, day);
        request(agent.path, 'nightly');
      }
    }
    void drain();
  };

  return {
    request,
    drain,
    modeOf,
    isPending: (agentPath) => queue.has(agentPath) || running.has(agentPath),
    start() {
      if (timer !== undefined) return;
      timer = setInterval(() => {
        try {
          tick();
        } catch (err) {
          logger.warn('[memory-tidy] the tick failed: %s', String(err));
        }
      }, TICK_MS);
      timer.unref?.();
    },
    stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
}

/**
 * The agent's nightly slot, in minutes after midnight: 02:00 plus up to three
 * hours, from a hash of its id, so a computer's agents do not all tidy at once.
 *
 * @param agentId - The agent.
 */
function nightlySlot(agentId: string): number {
  const spread = createHash('sha256').update(agentId).digest().readUInt16BE(0) % 180;
  return 2 * 60 + spread;
}

/** A hash of `MEMORY.md` and the inbox, so a note waiting in the inbox counts as a change. */
async function memoryHash(agentPath: string): Promise<string> {
  const hash = createHash('sha256');
  for (const file of [
    resolveMemoryFile(agentPath),
    resolveNoteFile(agentPath, MEMORY_INBOX_NOTE),
  ]) {
    hash.update(await readFile(file, 'utf8').catch(() => '\0'));
  }
  return hash.digest('hex');
}

/** Whether notes are waiting in the inbox: they skip the two-hour gap. */
async function hasInbox(agentPath: string): Promise<boolean> {
  return access(resolveNoteFile(agentPath, MEMORY_INBOX_NOTE)).then(
    () => true,
    () => false
  );
}
