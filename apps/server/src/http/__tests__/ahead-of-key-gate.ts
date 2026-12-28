/**
 * What stands ahead of the gate for a program's key (`lib/program-reach/key-level-gate.ts`,
 * DOR-5325) without being a capability on the mount, each with why a key's
 * level has no say there. `key-level-gate-order.test.ts` holds both lists equal
 * to the real app's; `contract/program-keys-hand-routes.contract.test.ts` skips
 * the first and sweeps everything else. The third list is the routes behind the
 * gate where no key is read at all, which that sweep holds equal to the server's.
 *
 * @module http/__tests__/ahead-of-key-gate
 */

const SIGN_IN = 'It signs a person in, before the session gate has read any key.';

/** Routes that answer a change ahead of the gate. */
export const ANSWERS_AHEAD: Readonly<Record<string, string>> = {
  'ALL /api/auth/*': SIGN_IN,
  'POST /api/desktop/sign-in': SIGN_IN,
  'POST /api/network-sign-in/start': SIGN_IN,
  'POST /api/network-sign-in/finish': SIGN_IN,
  'POST /api/owner-sign-in/passkey/options': SIGN_IN,
  'POST /api/owner-sign-in/passkey/finish': SIGN_IN,
  'POST /api/connectors/webhooks/:providerInstanceId':
    'A service sends it, and its signature over the raw body is what lets it in.',
};

const FIRST_SCAN = 'It waits for the first extension scan, then passes the request on.';
const MARKETPLACE_OFF = 'It says the marketplace is off, or passes the request on.';

/** Steps on one path that only hold or refuse, and never act. */
export const STEPS_AHEAD: Readonly<Record<string, string>> = {
  'ALL /api/marketplace': MARKETPLACE_OFF,
  'ALL /api/marketplace/*': MARKETPLACE_OFF,
  'ALL /api/extensions': FIRST_SCAN,
  'ALL /api/extensions/*': FIRST_SCAN,
  'ALL /api/ext/*': FIRST_SCAN,
  'ALL /api/extension-frame': FIRST_SCAN,
  'ALL /api/extension-frame/*': FIRST_SCAN,
  'ALL /api/extension-decisions': FIRST_SCAN,
  'ALL /api/extension-decisions/*': FIRST_SCAN,
  'ALL /api/connectors/mini-app-access': FIRST_SCAN,
  'ALL /api/connectors/mini-app-access/*': FIRST_SCAN,
  'ALL /api/runtime-control/starts/*': 'It refuses a malformed path, or passes the request on.',
};

const OWN_BEARER =
  'A test server’s stand-in for an outside service, which takes tokens of its own.';
const LINK_LISTENER = 'It is served only on a linked computer’s own listener, and is 404 here.';

/**
 * Routes where the session gate reads no key (`services/core/auth/session-gate.ts`),
 * so a caller with one is answered as a caller with none, each with what holds it.
 */
export const READS_NO_KEY: Readonly<Record<string, string>> = {
  'ALL /api/test/mcp-oauth/mcp': OWN_BEARER,
  'POST /api/test/fake-inference/v1/chat/completions': OWN_BEARER,
  'POST /api/test/mcp-oauth/register': OWN_BEARER,
  'POST /api/test/mcp-oauth/token': OWN_BEARER,
  'ALL /relay/computer': LINK_LISTENER,
  'ALL /relay/link': LINK_LISTENER,
  'POST /api/session-relay/passkeys/registrations':
    'It takes one live enrol statement, made by the person with their password, at this computer only.',
};
