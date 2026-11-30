/** A failed optional context-preparation step must not cost the accepted turn its answer. */
import { logger } from '../../../lib/logger.js';
import type { TriggerTurnOpts } from '../trigger-turn.js';

/**
 * A launch-time write the turn may not run without failed, such as a room seat's
 * pending birth (DOR-1692). Unlike optional context, it stops the launch.
 */
export class RequiredLaunchWriteError extends Error {
  /**
   * Name the failed write.
   *
   * @param cause - What the write threw.
   */
  constructor(cause: unknown) {
    super('A write this turn needs before it runs failed.', { cause });
    this.name = 'RequiredLaunchWriteError';
  }
}

/**
 * Prepare launch context best-effort. A failed required write stops launch.
 *
 * @param prepare - The caller's launch-time step.
 * @param sessionId - For the log line.
 */
export async function runPrepareLaunch(
  prepare: NonNullable<TriggerTurnOpts['prepareLaunch']>,
  sessionId: string
): Promise<Partial<Pick<TriggerTurnOpts, 'roomContext'>>> {
  try {
    return await prepare();
  } catch (err) {
    if (err instanceof RequiredLaunchWriteError) throw err;
    logger.warn('[turn] launch preparation failed; starting the turn as it was accepted', {
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return {};
  }
}
