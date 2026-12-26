/** A marked agent turn, and the flag that reads it, for route tests (DOR-3858). */
import type { StreamEvent } from '@dorkos/shared/types';

import { env } from '../../env.js';
import { countWhileRunning } from '../../services/core/turn-power/live-outsider-turns.js';

/**
 * Run `run` while an agent has a turn marked by outside words in progress.
 *
 * @param agentHome - The agent's folder.
 * @param run - What to run.
 */
export async function duringMarkedTurn<T>(agentHome: string, run: () => Promise<T>): Promise<T> {
  const turn = countWhileRunning(
    { cwd: agentHome },
    { outsider: true },
    (async function* () {
      yield { type: 'done', data: {} } as StreamEvent;
    })()
  );
  await turn.next();
  try {
    return await run();
  } finally {
    await turn.return(undefined);
  }
}

/**
 * Run one scenario with DOR-3858's boot flag temporarily set.
 *
 * @param enabled - The flag.
 * @param run - What to run.
 */
export async function withStrangerMarkFlag<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
  const key = 'DORKOS_MARK_STRANGER_TURNS';
  const target = env as unknown as Record<string, unknown>;
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, enumerable: true, value: enabled });
  try {
    return await run();
  } finally {
    if (previous) Object.defineProperty(target, key, previous);
    else Reflect.deleteProperty(target, key);
  }
}
