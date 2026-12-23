/**
 * The gate-bypass scan's DorkOS API key store effect (`gate-bypass-scan.test.ts`):
 * who may store an encrypted, endpoint-bound key and update its `providers` and
 * `runtimes` references. Its own file so the scan's list can grow without the
 * over-limit test file growing; spread into the scan's list in place.
 *
 * @module services/core/capabilities/__tests__/doe-credential-effects
 */
import type { ProtectedEffect } from './bypass-identity.js';

/** The key store effect. */
export const DOE_CREDENTIAL_EFFECTS: ProtectedEffect[] = [
  {
    what: 'stores an encrypted endpoint-bound DorkOS API key and updates its providers/runtimes config references',
    call: 'storeDoeCredential(',
    allowed: {
      'routes/runtimes-doe-setup.ts':
        'POST /api/runtimes/doe/credential runs the same loopback and refuseUnlessAccountOwner bars before the encrypted store is touched; the helper audits both changed config sections without logging the plaintext key. Moved with its routes from services/runtimes/connect/doe-setup-router.ts (DOR-2802)',
      'services/runtimes/connect/doe-credentials.ts': 'the definition itself',
      'routes/onboarding.ts':
        'POST /api/onboarding/first-run saves the key a person typed in the Own AI list, after the same loopback and refuseUnlessAccountOwner bars as POST /doe/credential, and only once the key passed `validateDoeSecret` and the service listed models with it. Its other writes (the default runtime, the DorkOS model setup, the credits record, the onboarding record, whose `firstRunPath`, `priorRuntime`, `welcomeEntryId`, `completedAt` and `dismissedAt` are operator-only) go through `services/core/onboarding/first-run.ts`, one call at a time, each leaving a logConfigWrite line (spec `one-minute-onboarding` §4.1)',
    },
  },
];
