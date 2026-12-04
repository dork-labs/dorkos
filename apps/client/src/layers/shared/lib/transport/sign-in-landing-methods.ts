/**
 * The page a browser lands on after a sign-in: its record and Try again.
 *
 * @module shared/lib/transport/sign-in-landing-methods
 */
import type { SignInLanding, SignInRetryResult } from '@dorkos/shared/sign-in-landing';
import { createTransportApiClient } from './api-client';

/** Create the sign-in landing methods bound to a base URL. */
export function createSignInLandingMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getSignInLanding(id: string): Promise<SignInLanding> {
      return api.call('signInLandings.get', { path: { id } });
    },

    async retrySignIn(id: string): Promise<SignInRetryResult> {
      return api.call('signInLandings.createRetries', { path: { id } });
    },
  };
}
