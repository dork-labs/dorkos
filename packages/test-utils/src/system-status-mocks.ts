import { vi } from 'vitest';
import { BUILTIN_MEMORY_PROVIDER_ID } from '@dorkos/shared/memory-provider';
import type { Transport } from '@dorkos/shared/transport';
import { telemetryDestinationTransportMocks } from './mock-telemetry-destinations.js';

/**
 * The mock transport's system status reads, and the choices that go with them:
 * the shell check, the load gate's waiting line (empty by default), and where
 * usage data goes (dorkos.ai only, by default). Also stopping a chat's watch,
 * which answers a made-up cancelled one.
 */
export function systemStatusTransportMocks(): ReturnType<
  typeof telemetryDestinationTransportMocks
> &
  Pick<
    Transport,
    | 'getMemoryProviderStatus'
    | 'getShellCheckStatus'
    | 'continueWithoutShellCheck'
    | 'getLoadGateWaitingLine'
    | 'actOnLoadGateJob'
    | 'reportTelemetryCardShown'
    | 'stopWaiting'
  > {
  return {
    getMemoryProviderStatus: vi.fn().mockResolvedValue({
      configuredId: BUILTIN_MEMORY_PROVIDER_ID,
      activeId: BUILTIN_MEMORY_PROVIDER_ID,
      benched: false,
      benchReason: null,
    }),
    getShellCheckStatus: vi
      .fn()
      .mockResolvedValue({ down: false, full: false, canContinue: false, continuing: false }),
    continueWithoutShellCheck: vi
      .fn()
      .mockResolvedValue({ down: true, full: true, canContinue: true, continuing: true }),
    getLoadGateWaitingLine: vi.fn().mockResolvedValue({ jobs: [] }),
    actOnLoadGateJob: vi.fn().mockResolvedValue({ jobs: [] }),
    reportTelemetryCardShown: vi.fn().mockResolvedValue(null),
    stopWaiting: vi.fn().mockImplementation((id: string) =>
      Promise.resolve({
        id,
        sessionId: 'chat-made-up',
        extensionId: 'made-up-watcher',
        appName: 'Made-up Watcher',
        label: 'A made-up watch',
        watches: null,
        state: 'cancelled',
        endedBy: 'person',
        notAfter: 0,
        fireCount: 0,
        lastFiredAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        endedAt: '2026-01-01T00:00:00.000Z',
      })
    ),
    ...telemetryDestinationTransportMocks(),
  };
}
