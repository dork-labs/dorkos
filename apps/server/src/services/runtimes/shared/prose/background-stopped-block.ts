/**
 * The words of the one-time `background_stopped` note (DOR-3844): a person
 * stopped all of this chat's background work since its last turn. Kept with
 * the other prose blocks; `session/turn-cutoff/background-stopped.ts` owes it.
 *
 * @module services/runtimes/shared/prose/background-stopped-block
 */
import type { BackgroundStoppedData } from '@dorkos/shared/additional-context';

/**
 * The note the agent's next turn carries, rendered by every runtime.
 *
 * @param data - What became of the work, and when it was stopped.
 */
export function formatBackgroundStopped(data: BackgroundStoppedData): string {
  const outcome =
    data.answer === 'ended'
      ? 'All of it stopped.'
      : 'DorkOS could not confirm that all of it stopped, so some of it may still be running.';
  return (
    `A person stopped all of this chat's background work at ${new Date(data.at).toISOString()}: ` +
    `the background commands and helper agents it had running. ${outcome} ` +
    'Do not wait for results from that work. Start it again only if it is still needed.'
  );
}
