/**
 * The telemetry destinations slice of the mock Transport (DOR-5000), its
 * "Forget this install" methods (DOR-5010) and its account-link method
 * (DOR-5723), and a factory for the sink view and one destination.
 *
 * @module test-utils/mock-telemetry-destinations
 */
import { vi } from 'vitest';
import type {
  TelemetryDestinationView,
  TelemetrySinkView,
} from '@dorkos/shared/telemetry-destinations';
import type { TelemetryForgetStatus } from '@dorkos/shared/telemetry-forget';
import type { Transport } from '@dorkos/shared/transport';

/** The telemetry destination and forget methods of the Transport port. */
type TelemetryDestinationMethods = Pick<
  Transport,
  | 'getTelemetrySinkView'
  | 'addTelemetryDestination'
  | 'updateTelemetryDestination'
  | 'removeTelemetryDestination'
  | 'testTelemetryDestination'
  | 'setTelemetryBuiltInDestination'
  | 'getTelemetryForgetStatus'
  | 'forgetTelemetryInstall'
  | 'getTelemetryAccountLink'
  | 'setTelemetryAccountLink'
>;

/** What a build with "Forget this install" off answers: not offered, not linked, never forgotten. */
const FORGET_STATUS_OFF: TelemetryForgetStatus = {
  available: false,
  linkedAvailable: false,
  account: 'none',
  forgottenAt: null,
};

/**
 * One destination that is on and sends over https, overridden field by field.
 *
 * @param overrides - The fields this test cares about.
 */
export function createMockTelemetryDestination(
  overrides: Partial<TelemetryDestinationView> = {}
): TelemetryDestinationView {
  return {
    id: 'td_madeup01',
    name: null,
    enabled: true,
    format: 'dorkos',
    address: 'https://ingest.example.test',
    unencrypted: false,
    ...overrides,
  };
}

/**
 * The sink view of a server with no environment overrides: dorkos.ai on, no
 * kill switch, no destinations, overridden field by field.
 *
 * @param overrides - The fields this test cares about.
 */
export function createMockTelemetrySinkView(
  overrides: Partial<TelemetrySinkView> = {}
): TelemetrySinkView {
  return {
    builtIn: { value: 'dorkos', source: 'config' },
    defaultOverride: false,
    killSwitch: false,
    envPosthog: null,
    destinations: [],
    ...overrides,
  };
}

/** Mock telemetry destination methods: the default view, and writes a test must stub before using. */
export function telemetryDestinationTransportMocks(): TelemetryDestinationMethods {
  return {
    getTelemetrySinkView: vi.fn().mockResolvedValue(createMockTelemetrySinkView()),
    addTelemetryDestination: vi
      .fn()
      .mockRejectedValue(new Error('addTelemetryDestination not mocked')),
    updateTelemetryDestination: vi
      .fn()
      .mockRejectedValue(new Error('updateTelemetryDestination not mocked')),
    removeTelemetryDestination: vi
      .fn()
      .mockRejectedValue(new Error('removeTelemetryDestination not mocked')),
    testTelemetryDestination: vi
      .fn()
      .mockRejectedValue(new Error('testTelemetryDestination not mocked')),
    setTelemetryBuiltInDestination: vi
      .fn()
      .mockRejectedValue(new Error('setTelemetryBuiltInDestination not mocked')),
    getTelemetryForgetStatus: vi.fn().mockResolvedValue({ ...FORGET_STATUS_OFF }),
    forgetTelemetryInstall: vi
      .fn()
      .mockRejectedValue(new Error('forgetTelemetryInstall not mocked')),
    getTelemetryAccountLink: vi
      .fn()
      .mockResolvedValue({ linkAnalyticsToAccount: null, waitingForLink: false }),
    setTelemetryAccountLink: vi
      .fn()
      .mockRejectedValue(new Error('setTelemetryAccountLink not mocked')),
  };
}
