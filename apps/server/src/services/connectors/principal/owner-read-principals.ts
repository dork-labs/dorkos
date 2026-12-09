/**
 * The owner's own read principals (DOR-5645): a proof the person-only "list this account's teams"
 * door mints for one request, so the broker can run that one read as the person, under the agent
 * the person picked. The broker accepts an `operator` principal only when this module minted it;
 * every other operator principal still fails revalidation, as before.
 *
 * A proof lives as long as the request holds it (a WeakSet): nothing outside this process can
 * forge one, and nothing keeps one alive.
 *
 * @module services/connectors/principal/owner-read-principals
 */
import type {
  ConnectorOwnerAuthority,
  ServerPrincipalProof,
} from '../../core/connections-lease/index.js';
import { createServerPrincipal } from './server-principal.js';

const minted = new WeakSet<ServerPrincipalProof>();

/**
 * A principal for one owner read: the owner, as the person, never an agent. The read still runs
 * under the agent the call names, with that agent's own grants.
 *
 * @param owner - The owner the account-decision bar resolved.
 */
export function mintOwnerReadPrincipal(owner: ConnectorOwnerAuthority): ServerPrincipalProof {
  const principal = createServerPrincipal({ kind: 'operator', owner });
  minted.add(principal);
  return principal;
}

/**
 * Whether this module minted the principal, so the broker may run it.
 *
 * @param principal - The principal a call carries.
 */
export function isOwnerReadPrincipal(principal: ServerPrincipalProof): boolean {
  return minted.has(principal);
}
