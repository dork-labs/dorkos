/**
 * The work queue slice of the mock Transport (DOR-3462), and the one spread that
 * brings it, the promises, to-dos, global MCP, programs and published pages slices into `createMockTransport`,
 * so that file stays inside its line limit.
 *
 * @module test-utils/mock-work-queue
 */
import { vi } from 'vitest';
import type { Transport } from '@dorkos/shared/transport';
import { globalMcpTransportMocks } from './mock-global-mcp.js';
import { pagesTransportMocks } from './mock-pages.js';
import { programsTransportMocks } from './mock-programs.js';
import { sendPolicyTransportMocks } from './mock-send-policy.js';
import { todoPromiseTransportMocks } from './mock-todo-promises.js';
import { todoTransportMocks } from './mock-todos.js';

/** The work queue methods of the Transport port. */
type WorkQueueMethods = Pick<
  Transport,
  'getWorkQueue' | 'updateWorkQueue' | 'setWorkQueuesStopped'
>;

/**
 * Mock work queue methods: a queue that is on, one at a time, and writes a test must
 * stub before using.
 */
function workQueueTransportMocks(): WorkQueueMethods {
  return {
    getWorkQueue: vi.fn().mockImplementation((agentId: string) =>
      Promise.resolve({
        agentId,
        enabled: true,
        target: 1,
        allStopped: false,
        hold: null,
      })
    ),
    updateWorkQueue: vi.fn().mockRejectedValue(new Error('updateWorkQueue not mocked')),
    setWorkQueuesStopped: vi.fn().mockRejectedValue(new Error('setWorkQueuesStopped not mocked')),
  };
}

/** The promises, to-dos, work queue, global MCP, programs and published pages methods, for `createMockTransport` to spread. */
export function agentWorkTransportMocks() {
  return {
    ...todoPromiseTransportMocks(),
    ...todoTransportMocks(),
    ...workQueueTransportMocks(),
    ...globalMcpTransportMocks(),
    ...programsTransportMocks(),
    ...sendPolicyTransportMocks(),
    ...pagesTransportMocks(),
  };
}
