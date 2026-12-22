/**
 * "Forget this install" Transport method factory (DOR-5010).
 *
 * The app's side of `/api/telemetry-forget`. A refused forget answers
 * `ok: false` rather than throwing. Every call goes through the generated API
 * client.
 *
 * @module shared/lib/transport/telemetry-forget-methods
 */
import type { TelemetryForgetResult, TelemetryForgetStatus } from '@dorkos/shared/telemetry-forget';
import { createTransportApiClient } from './api-client';

/**
 * Create the "Forget this install" methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createTelemetryForgetMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  // The casts keep each door's own answer type, as the destination methods do.
  return {
    async getTelemetryForgetStatus(): Promise<TelemetryForgetStatus> {
      return (await api.call('telemetry.forget_status', {})) as TelemetryForgetStatus;
    },

    async forgetTelemetryInstall(): Promise<TelemetryForgetResult> {
      return (await api.call('telemetry.forget_install', {})) as TelemetryForgetResult;
    },
  };
}
