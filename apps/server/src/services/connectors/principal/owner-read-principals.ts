/**
 * The owner's own read principals (DOR-5645): a proof a person-only door mints for one request, so
 * the broker can run one named read as the person, under one of the person's agents. The broker
 * accepts an `operator` principal only when this module minted it; every other operator principal
 * still fails revalidation, as before.
 *
 * Each proof is minted for one entry of {@link OWNER_READS}, and the broker runs only that entry's
 * operations with it: the team picker's (DOR-5645) and the pull request lists' (DOR-5458). A new
 * read is a new entry here, which `__tests__/agent-allowance-census.test.ts` pins.
 *
 * A proof lives as long as the request holds it (a WeakMap): nothing outside this process can
 * forge one, and nothing keeps one alive.
 *
 * @module services/connectors/principal/owner-read-principals
 */
import type {
  ConnectorOwnerAuthority,
  ServerPrincipalProof,
} from '../../core/connections-lease/index.js';
import { createServerPrincipal } from './server-principal.js';

/** Every read the owner's own principals may run: the app, and its operations by exact name. */
export const OWNER_READS = {
  /** The person's team picker (`access/allowance-teams.ts`), newest name first. */
  'linear-teams': {
    toolkit: 'linear',
    operations: ['LINEAR_LIST_LINEAR_TEAMS', 'LINEAR_GET_ALL_LINEAR_TEAMS'],
  },
  /** Whether a pull request is open, merged or closed (`pull-request-states/`). */
  'pull-request-states': {
    toolkit: 'github',
    operations: ['GITHUB_LIST_PULL_REQUESTS', 'GITHUB_GET_A_PULL_REQUEST'],
  },
} as const satisfies Record<string, { toolkit: string; operations: readonly string[] }>;

/** The name of one entry of {@link OWNER_READS}. */
export type OwnerRead = keyof typeof OWNER_READS;

const minted = new WeakMap<ServerPrincipalProof, OwnerRead>();

/**
 * A principal for one owner read: the owner, as the person, never an agent. The read still runs
 * under the agent the call names, with that agent's own grants.
 *
 * @param owner - The owner the account-decision bar resolved.
 * @param read - The one read it is for.
 */
export function mintOwnerReadPrincipal(
  owner: ConnectorOwnerAuthority,
  read: OwnerRead
): ServerPrincipalProof {
  const principal = createServerPrincipal({ kind: 'operator', owner });
  minted.set(principal, read);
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

/**
 * Whether the principal was minted for this very operation.
 *
 * @param principal - The principal a call carries.
 * @param operation - The prepared operation's app and name.
 */
export function ownerReadCovers(
  principal: ServerPrincipalProof,
  operation: { readonly toolkit: string; readonly operationSlug: string }
): boolean {
  const read = minted.get(principal);
  if (read === undefined) return false;
  const { toolkit, operations } = OWNER_READS[read];
  return (
    operation.toolkit.toLowerCase() === toolkit &&
    (operations as readonly string[]).includes(operation.operationSlug)
  );
}
