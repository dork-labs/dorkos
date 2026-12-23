/**
 * The Transport methods for a chat's watches (spec `one-wake-and-watchers` §8.2).
 *
 * @module shared/lib/transport/wake-methods
 */
import type { WakeRegistrationView } from '@dorkos/shared/wake-schemas';
import { createTransportApiClient } from './api-client';

/**
 * The methods.
 *
 * @param baseUrl - The API's base URL.
 */
export function createWakeMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async stopWaiting(registrationId: string): Promise<WakeRegistrationView> {
      return (await api.call('wakes.cancel', {
        path: { registrationId },
      })) as WakeRegistrationView;
    },
  };
}
