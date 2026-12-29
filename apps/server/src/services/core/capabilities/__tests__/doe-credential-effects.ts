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
      'routes/runtime-settings-reader.ts':
        'the setup port behind runtimes.save_doe_key (POST /api/runtimes/doe/credential), whose front-door bar takes the person at this computer only, on its path and by id, before the encrypted store is touched; the helper audits both changed config sections without logging the plaintext key (DOR-4978)',
      'services/runtimes/connect/doe-credentials.ts': 'the definition itself',
      'routes/onboarding.ts':
        'POST /api/onboarding/first-run saves the key a person typed in the Own AI list, behind the account-owner bar and its place check (`onboarding.apply_first_run`), and only once the key passed `validateDoeSecret` and the service listed models with it. Its other writes (the default runtime, the DorkOS model setup, the credits record, the onboarding record, whose `firstRunPath`, `priorRuntime`, `welcomeEntryId`, `completedAt` and `dismissedAt` are operator-only) go through `services/core/onboarding/first-run.ts`, one call at a time, each leaving a logConfigWrite line (spec `one-minute-onboarding` §4.1)',
    },
  },
];
