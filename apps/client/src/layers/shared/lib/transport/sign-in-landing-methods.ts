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
      return (await api.call('sign-in-landings.get', { path: { id } })) as SignInLanding;
    },

    async retrySignIn(id: string): Promise<SignInRetryResult> {
      // Neither call ever waits for an approval, so the result is the success body.
      return (await api.call('sign-in-landings.retry', { path: { id } })) as SignInRetryResult;
    },
  };
}
