/**
 * Hand the computer side the person gate (spec `computer-side-starts-alone`
 * §7.5), composed from the front door's own checks in `core/auth`.
 *
 * Each method calls its `core/auth` function at call time, so the answer is
 * the one those functions gave the computer-side callers when they imported
 * them directly: the same gate, the same credential check, the same network
 * list, the same live-connection registry.
 *
 * Runs at the first startup step, before anything can serve a request, beside
 * the asks and the agent facts. Harness boot wires it too. A computer entry
 * serves no person and wires none, so there every check refuses
 * (`services/core/person-gate/person-gate.ts`). A composition root: it may
 * import every side.
 *
 * @module startup/person-gate
 */
import { createHash } from 'node:crypto';
import { eq, session, type Db } from '@dorkos/db';
import { fromNodeHeaders, getAuth, readAuthDb, type Auth } from '../services/core/auth/index.js';
import { findOwnerAccount } from '../services/core/auth/accounts.js';
import { canExpose } from '../services/core/auth/exposure-guard.js';
import { gateAccessFor } from '../services/core/auth/gate-policy.js';
import { checkPresentedKey, verifyRequestAuth } from '../services/core/auth/session-gate.js';
import { registerLiveConnection } from '../services/core/auth/sessions/live-connections.js';
import { registerWithCredential } from '../services/core/auth/programs/live-program-connections.js';
import { sessionWorksOn } from '../services/core/auth/sessions/session-route.js';
import { refuseUpgradeFromNetwork } from '../services/core/auth/sessions/network-level.js';
import { setPersonGate, type PersonGate } from '../services/core/person-gate/person-gate.js';

/** Where the gate reads Better Auth and its database; read per call. */
interface PersonGateSources {
  /** The Better Auth instance, or `undefined` before it is made. */
  readonly auth: () => Auth | undefined;
  /** The database auth keeps its rows in, or `undefined` before it is open. */
  readonly db: () => Db | undefined;
}

/** This process's own Better Auth singleton and its database. */
const processAuth: PersonGateSources = { auth: () => getAuth(), db: () => readAuthDb() };

/**
 * The person gate over `core/auth`.
 *
 * The request checks (`accessFor`, `verifyPerson`, the network level,
 * `canExpose`, the live-connection registry) are the front door's own and read
 * its singletons. `sources` feeds the three reads the private browser
 * authority makes (the owner account, a fresh cookie check, a stored sign-in),
 * so a test can point them at its own Better Auth instance.
 *
 * @param sources - Where those three read; this process's own by default.
 * @internal Exported for testing.
 */
export function createPersonGate(sources: PersonGateSources = processAuth): PersonGate {
  return {
    accessFor: (facts) => gateAccessFor(facts),
    verifyPerson: (facts) => verifyRequestAuth(facts),
    checkPresentedKey: async (facts) => {
      const outcome = await checkPresentedKey(facts);
      return outcome.kind === 'refused' ? { kind: 'refused' } : outcome;
    },
    registerLiveConnection: (sessionId, userId, close, kind) =>
      registerLiveConnection(sessionId, userId, close, kind),
    registerWithCredential: (user, close) => registerWithCredential(user, close),
    refusesUpgradeFromNetwork: (req, pathname) =>
      refuseUpgradeFromNetwork(req, pathname) !== undefined,
    canExpose: () => canExpose(),
    ownerAccount: () => {
      const db = sources.db();
      return db ? findOwnerAccount(db) : null;
    },
    cookiePersonAtThisComputer: async (cookie) => {
      const auth = sources.auth();
      if (!auth) return null;
      const authenticated = await auth.api.getSession({
        headers: fromNodeHeaders({ cookie }),
        query: { disableCookieCache: true, disableRefresh: true },
      });
      // A session works only on the route it was made on (DOR-2969). This
      // reads only a cookie, with no request to say which route it came in
      // on, so it accepts only a session that works at this computer. Whoever
      // lets another route reach it must pass that request's route here.
      if (
        !authenticated?.session?.id ||
        !authenticated.user?.id ||
        !sessionWorksOn(authenticated.session, 'local')
      )
        return null;
      return { sessionId: authenticated.session.id, userId: authenticated.user.id };
    },
    sessionRecord: (sessionId) => {
      const row = sources.db()?.select().from(session).where(eq(session.id, sessionId)).get();
      if (!row) return null;
      // The same digest the private browser authority made of the whole row
      // before C6, so a grant minted before still compares equal.
      const digest = createHash('sha256').update(JSON.stringify(row)).digest('hex');
      return { id: row.id, userId: row.userId, expiresAt: row.expiresAt, digest };
    },
  };
}

/**
 * Fill the person gate with this server's own, over `core/auth`. It takes no
 * gate: this file is on Security's deep list and its call sites are not, so no
 * call site can hand in another (Security, C6). Only this file may import
 * `setPersonGate` (`PERSON_GATE_SLOT_BAN` in the server's ESLint config); tests
 * may set the slot directly.
 */
export function wirePersonGate(): void {
  setPersonGate(createPersonGate());
}
