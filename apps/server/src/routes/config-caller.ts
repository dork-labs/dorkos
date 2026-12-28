/**
 * What the settings read tells its caller about its own connection, worked out from the real
 * request. The capability mount hands it to `config.get` as its `configCaller` request fact
 * (`capability-request-facts.ts`), on `GET /api/config` and on `/invoke` alike.
 *
 * @module routes/config-caller
 */
import type { RequestFacts } from '../http/request-facts.js';
import { isAtThisComputer, isOnEncryptedConnection } from '../services/core/auth/gate-policy.js';
import { approvalAnswerContext } from '../services/core/auth/sessions/remote-answer-device.js';
import { requestSessionRoute } from '../services/core/auth/sessions/session-route.js';
import type { SettingsCaller } from '../services/core/config/settings-read/settings-caller.js';

/**
 * The settings read's four fields about the caller, for one request.
 *
 * @param facts - The real inbound request's facts.
 */
export async function settingsCallerOf(facts: RequestFacts): Promise<SettingsCaller> {
  const here = isAtThisComputer(facts);
  return Object.freeze({
    // The connect endpoints under `/api/runtimes` are loopback-only, so a phone reaching DorkOS
    // over the tunnel was shown a Sign in button that could only ever 403 (DOR-1655). Answered by
    // the same reader those endpoints refuse with, so the app is told exactly what they would do.
    isLocalCaller: here,
    // Where the owner may change the front door and the session relay: the desk, or any encrypted
    // connection (DOR-3172).
    onTrustedConnection: here || isOnEncryptedConnection(facts),
    callerRoute: requestSessionRoute(facts),
    approvalAnswerContext: await approvalAnswerContext(facts),
  });
}
