/**
 * The server's half of the agent id fold (DOR-5604): the hash, salted with this
 * install's id. `@dorkos/shared/agent-id-fold` holds the rest, browser-safe.
 *
 * @module lib/identity/agent-id-fold
 */
import { createHash } from 'node:crypto';
import { FOLDED_AGENT_ID_PREFIX, installAgentIdFold } from '@dorkos/shared/agent-id-fold';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The folded id of a non-ULID agent id on the install `installId` names: ten
 * zeros, then the first 80 bits of a SHA-256 over a domain tag, the install id
 * and the old id, in Crockford base 32.
 *
 * @param installId - This install's own id.
 * @param id - The old id, as written.
 */
export function deriveFoldedAgentId(installId: string, id: string): string {
  const digest = createHash('sha256')
    .update(`dorkos-agent-id\u0000${installId}\u0000${id}`)
    .digest();
  let bits = 0n;
  for (let i = 0; i < 10; i += 1) bits = (bits << 8n) | BigInt(digest[i]);
  let random = '';
  for (let i = 15; i >= 0; i -= 1) random += CROCKFORD[Number((bits >> BigInt(i * 5)) & 31n)];
  return FOLDED_AGENT_ID_PREFIX + random;
}

/**
 * Give the fold this install's id. The server calls it once at boot, before
 * anything reads an `agent.json`.
 *
 * @param installId - This install's own id (`lib/instance-id.ts`).
 * @throws {TypeError} When the id is empty.
 */
export function configureAgentIdFold(installId: string): void {
  if (!installId) throw new TypeError('The agent id fold needs a non-empty install id');
  installAgentIdFold((id) => deriveFoldedAgentId(installId, id));
}
