/**
 * Whether an HTTP request is a command in an agent's own shell on this computer: the
 * `agent-shell` caller bar's door (DOR-5645), worked out by the capability dispatcher.
 *
 * @module routes/agent-shell-door
 */
import type { RequestFacts } from '../http/request-facts.js';
import { isFromNetwork } from '../services/core/auth/sessions/network-level.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import { presentsProgramCredential } from '../lib/http/program-credential.js';

/**
 * Whether the request is a command in an agent's own shell on this computer, and nothing a
 * browser or another computer could send: it reached the main listener from this computer,
 * carries no program credential, and carries no cookie, no `Origin` and no `Sec-Fetch-Site`
 * header. A browser sends one of the last three on a cross-origin request, so a page cannot
 * borrow an agent's door. The agent token is checked by the bar itself, not here.
 *
 * @param facts - The request's facts.
 */
export function isAgentShellDoor(facts: RequestFacts): boolean {
  const headers = facts.headers;
  return (
    isAtThisComputer(facts) &&
    !isFromNetwork(facts) &&
    !presentsProgramCredential(facts) &&
    headers.cookie === undefined &&
    headers.origin === undefined &&
    headers['sec-fetch-site'] === undefined
  );
}
