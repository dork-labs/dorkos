import type { TaskRun } from '@dorkos/shared/types';
import { runAccountMoveLine } from '../../lib/run-account-move';

/** What a run says when its schedule remembers its last run and its agent moved computers. */
const STARTED_OVER_LINE = 'Started over in a new chat: its agent moved to another computer.';

/**
 * The muted lines on a run that did not go on where the last one did: it ran on
 * another account because its own could not take it (DOR-5097), or its schedule
 * started over because its agent moved.
 */
export function RunMoveLines({ run }: { run: TaskRun }) {
  const lines = [
    { slot: 'run-account-move', text: runAccountMoveLine(run) },
    { slot: 'run-started-over', text: run.startedOver ? STARTED_OVER_LINE : null },
  ];
  return lines.map(
    ({ slot, text }) =>
      text && (
        <span
          key={slot}
          data-slot={slot}
          className="text-muted-foreground break-words sm:truncate"
          title={text}
        >
          {text}
        </span>
      )
  );
}
