/**
 * Whether a request that carries a verified key is that program's own call
 * (DOR-5463): the rule `context.caller` follows (`services/core/capabilities/
 * context/caller.ts`), asked of the headers alone, so every surface that
 * verifies a key can tell. A request with an agent's token (live, revoked or
 * unknown) is that agent, and an approval-token retry has no caller, whatever
 * key rides beside either. An agent's token sent as a bearer is no key at all
 * and never verifies. Pure: it reads headers and nothing else.
 *
 * @module lib/http/program-call
 */
import type { IncomingHttpHeaders } from 'node:http';
import { APPROVAL_TOKEN_HEADER } from '../../services/core/capabilities/approval-wording.js';
import { AGENT_IDENTITY_HEADER } from './agent-identity-header.js';

/**
 * Whether a key-bearing request's caller is the program the key names.
 *
 * @param headers - The request's headers, as Node parsed them.
 */
export function isProgramsOwnCall(headers: IncomingHttpHeaders): boolean {
  return (
    headers[AGENT_IDENTITY_HEADER] === undefined && headers[APPROVAL_TOKEN_HEADER] === undefined
  );
}
