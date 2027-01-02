/**
 * What DorkOS tells the owner when a way to prove their sign-in is added or
 * removed: a passkey or an authenticator app (DOR-3647). The emitter is
 * `routes/owner-factors.ts`.
 *
 * Declared here and spread into the registry, like `web-device-notifications.ts`.
 * One row per factor. It names the kind and, for a passkey, the address it
 * works on: never a key, a code or a secret.
 *
 * WHY KERNEL. It lived in `core/auth/factors/` and moved here (spec
 * `computer-side-starts-alone` C23a, Security condition C12): keeping it in
 * `core/auth` put that folder on the computer side's import graph. It is pure
 * notification metadata: no sign-in check, no I/O and no space state, and its
 * one import of the registry is a type. Both rows stay `relay: 'never'`, so no
 * chat bridge ever carries a sign-in change.
 *
 * @module services/core/sign-in-notices/sign-in-check-notifications
 */
import type { NotificationRegistryEntry } from '../../notifications/notification-registry.js';

/** The payloads, joined into `NotificationPayloads`. */
export interface SignInCheckPayloads {
  /** A passkey or authenticator app was added to the owner's account. */
  'signin.check_added': {
    /** The new factor's id. The subject. */
    factorId: string;
    kind: 'passkey' | 'authenticator';
    /** A passkey's address, e.g. `localhost`. */
    host?: string;
  };
  /** A passkey or authenticator app was removed from the owner's account. */
  'signin.check_removed': {
    /** The removed factor's id. The subject. */
    factorId: string;
    kind: 'passkey' | 'authenticator';
  };
}

/** The remedy every row names. */
const REMEDY = 'Not you? Remove it in Settings, then change the computer password.';

/** The entries, spread into the registry's `ENTRIES`. */
export const SIGN_IN_CHECK_ENTRIES: {
  [K in keyof SignInCheckPayloads]: NotificationRegistryEntry<K>;
} = {
  'signin.check_added': {
    kind: 'signin.check_added',
    // Notable: nothing waits on a person, but the owner should see it.
    tier: 'notable',
    storage: 'event',
    subjectType: 'system',
    locate: (p) => ({ subjectId: p.factorId }),
    title: (p) => (p.kind === 'passkey' ? 'A passkey was added' : 'An authenticator app was added'),
    body: (p) => (p.kind === 'passkey' && p.host ? `It works on ${p.host}. ${REMEDY}` : REMEDY),
    dedupeKey: (p) => `signin-check:${p.factorId}`,
    relay: 'never',
  },
  'signin.check_removed': {
    kind: 'signin.check_removed',
    tier: 'notable',
    storage: 'event',
    subjectType: 'system',
    locate: (p) => ({ subjectId: p.factorId }),
    title: (p) =>
      p.kind === 'passkey' ? 'A passkey was removed' : 'An authenticator app was removed',
    body: () => 'Not you? Change the computer password, then add a sign-in check again.',
    dedupeKey: (p) => `signin-check-removed:${p.factorId}`,
    relay: 'never',
  },
};
