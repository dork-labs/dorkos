import { STEP_UP_REQUIRED_CODE } from '@dorkos/shared/step-up';
import { awayFromTheComputerSentence, STEP_UP_NOT_CONFIRMED_MESSAGE } from '@/layers/shared/lib';

/**
 * What a write switch says when a change didn't happen. Not confirming it's you, or asking from a
 * device that may not, is no failure: a calm line says nothing changed, so it never looks like it
 * saved (DOR-4909).
 *
 * @param error - What the change was rejected with, or `null` when it wasn't.
 */
export function SwitchNotSaved({ error }: { error: Error | null }) {
  if (!error) return null;
  const calm =
    (error as { code?: unknown }).code === STEP_UP_REQUIRED_CODE
      ? STEP_UP_NOT_CONFIRMED_MESSAGE
      : awayFromTheComputerSentence(error);
  return calm ? (
    <p role="status" className="text-status-warning-fg text-sm font-medium">
      {calm}
    </p>
  ) : (
    <p role="alert" className="text-destructive text-sm">
      Couldn’t change this. Try again.
    </p>
  );
}
