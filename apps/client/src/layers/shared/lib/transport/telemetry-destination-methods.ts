/**
 * Telemetry destinations Transport method factory (DOR-5000).
 *
 * The app's side of `/api/telemetry-destinations`. These are plain calls: the
 * window's `fetch` waits on "Confirm it's you" for a held change, so a caller
 * reads the change's own answer. Every call goes through the generated API
 * client.
 *
 * @module shared/lib/transport/telemetry-destination-methods
 */
import type {
  TelemetryDestinationAddInput,
  TelemetryDestinationTestResult,
  TelemetryDestinationUpdateInput,
  TelemetryDestinationView,
  TelemetrySinkView,
} from '@dorkos/shared/telemetry-destinations';
import { createTransportApiClient } from './api-client';

/**
 * Create the telemetry destination methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createTelemetryDestinationMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  // Each documented answer also lists the capability mount's 202 approval answer,
  // which the window's `fetch` waits through; the casts keep the change's own type.
  return {
    async getTelemetrySinkView(): Promise<TelemetrySinkView> {
      return (await api.call('telemetry.list_destinations', {})) as TelemetrySinkView;
    },

    async addTelemetryDestination(
      input: TelemetryDestinationAddInput
    ): Promise<TelemetryDestinationView> {
      const answer = await api.call('telemetry.add_destination', { body: input });
      return answer as TelemetryDestinationView;
    },

    async updateTelemetryDestination({
      id,
      ...change
    }: TelemetryDestinationUpdateInput): Promise<TelemetryDestinationView> {
      const answer = await api.call('telemetry.update_destination', {
        path: { id },
        body: change,
      });
      return answer as TelemetryDestinationView;
    },

    async removeTelemetryDestination(id: string): Promise<void> {
      await api.call('telemetry.remove_destination', { path: { id } });
    },

    async testTelemetryDestination(id: string): Promise<TelemetryDestinationTestResult> {
      const answer = await api.call('telemetry.test_destination', { path: { id } });
      return answer as TelemetryDestinationTestResult;
    },

    async setTelemetryBuiltInDestination(alsoSendToDorkos: boolean): Promise<TelemetrySinkView> {
      const answer = await api.call('telemetry.set_built_in_destination', {
        body: { alsoSendToDorkos },
      });
      return answer as TelemetrySinkView;
    },
  };
}
