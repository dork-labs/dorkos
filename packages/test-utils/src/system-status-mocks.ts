import { vi } from 'vitest';
import { BUILTIN_MEMORY_PROVIDER_ID } from '@dorkos/shared/memory-provider';
import type { Transport } from '@dorkos/shared/transport';
import { telemetryDestinationTransportMocks } from './mock-telemetry-destinations.js';

/**
 * The mock transport's system status reads, and the choices that go with them:
 * the shell check, the load gate's waiting line (empty by default), and where
 * usage data goes (dorkos.ai only, by default).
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
    ...telemetryDestinationTransportMocks(),
  };
}
