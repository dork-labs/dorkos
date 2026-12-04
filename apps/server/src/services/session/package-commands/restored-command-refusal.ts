import { RESTORED_COMMAND_WAITING } from '@dorkos/shared/turn-hand-over';

export { RESTORED_COMMAND_WAITING };

/** The exact draft is no longer available to replace. */
export const RESTORED_COMMAND_MISSING = {
  refused: 'RESTORED_COMMAND_MISSING',
  message: 'This command draft is no longer available.',
} as const;

/** Return a refusal from the queue before anything could be dispatched. */
export class RestoredCommandRefusal extends Error {
  constructor(readonly refusal: typeof RESTORED_COMMAND_MISSING | typeof RESTORED_COMMAND_WAITING) {
    super(refusal.message);
    this.name = 'RestoredCommandRefusal';
  }
}
