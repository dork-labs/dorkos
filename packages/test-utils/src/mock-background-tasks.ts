/**
 * Transport mocks for a chat's background tasks: stopping one, and stopping
 * all of them (DOR-3844), kept out of `mock-factories.ts`, which may only shrink.
 *
 * @module test-utils/mock-background-tasks
 */
import { vi } from 'vitest';
import type { Transport } from '@dorkos/shared/transport';

/** The background-task stops of a mock transport. */
export function backgroundTaskTransportMocks(): Pick<Transport, 'stopTask' | 'stopBackgroundWork'> {
  return {
    // Nothing ran, so nothing stopped: the honest default for a mock with no turn.
    stopTask: vi.fn().mockResolvedValue({
      receipt: { outcome: 'not-running', reason: 'no-open-turn', runtime: 'mock' },
      taskId: '',
    }),
    stopBackgroundWork: vi.fn().mockResolvedValue({ answer: 'none' }),
  };
}
