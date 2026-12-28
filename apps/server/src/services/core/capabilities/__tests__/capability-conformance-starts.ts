import { noopLogger } from '@dorkos/shared/logger';
import type { CapabilityDeps } from '../capability-definition.js';

/** What the Shape doors work with here: a data directory with no Shapes installed. */
export const shapeListDeps: NonNullable<CapabilityDeps['shapeListDeps']> = {
  dorkHome: '/nonexistent-conformance-home',
  activeShape: () => null,
  // Every apply here waits on its card, so nothing is ever looked up.
  applyDeps: {} as never,
  forkDeps: { dorkHome: '/nonexistent-conformance-home', logger: noopLogger },
};

/** Ordinary spin-off input and strict lease inputs for an unbound conformance caller. */
export function conformanceStartInputs(cwd: string) {
  const start = { prompt: 'Conformance', cwd };
  const lease = {
    v: 1,
    sessionId: '00000000-0000-4000-8000-000000000001',
    leaseId: '00000000-0000-4000-8000-000000000002',
    leaseSecret: 'x'.repeat(43),
  };
  return {
    'chat.start_spin_off': start,
    'runtime-control.prepare': start,
    'runtime-control.release': lease,
    'runtime-control.cancel': lease,
    'runtime-control.status': lease,
  };
}
