/**
 * The words of the one-time `background_stopped` note (DOR-3844): a person,
 * or DorkOS itself (with why), stopped this chat's background work since its
 * last turn, or a stopped turn's own work was stopped with it (DOR-3285). Kept with the other prose blocks;
 * `session/turn-cutoff/background-stopped.ts` owes it.
 *
 * @module services/runtimes/shared/prose/background-stopped-block
 */
import type { BackgroundEndReason, BackgroundStoppedData } from '@dorkos/shared/additional-context';

/** Why DorkOS stopped it, in the agent's note (DOR-3844). */
const WHY: Record<BackgroundEndReason, string> = {
  ceiling: 'because it had run four hours past the reply that started it',
  reclaim: "to free this chat's slot for another chat",
  pause: 'because this agent was paused',
  credits: 'because this computer was unlinked from DorkOS credits',
};

/**
 * The note the agent's next turn carries, rendered by every runtime.
 *
 * @param data - What became of the work, when, and why DorkOS stopped it.
 */
export function formatBackgroundStopped(data: BackgroundStoppedData): string {
  const outcome =
    data.answer === 'ended'
      ? 'All of it stopped.'
      : 'DorkOS could not confirm that all of it stopped, so some of it may still be running.';
  const at = new Date(data.at).toISOString();
  const what =
    data.jobs !== undefined
      ? `${data.jobs} background ${data.jobs === 1 ? 'job' : 'jobs'} (commands or helper agents)`
      : 'the background commands and helper agents it had running';
  const who =
    data.cause === 'turn-stop'
      ? `The turn that started it was stopped at ${at}, and DorkOS stopped its work with it: ${what}.`
      : data.reason === undefined
        ? `A person stopped all of this chat's background work at ${at}: ${what}.`
        : `DorkOS stopped this chat's background work at ${at}, ${WHY[data.reason]}: ${what}.`;
  return (
    `${who} ${outcome} ` +
    'Do not wait for results from that work. Start it again only if it is still needed.'
  );
}
