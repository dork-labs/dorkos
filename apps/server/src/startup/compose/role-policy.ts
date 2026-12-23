/**
 * One role policy (spec `computer-side-starts-alone` §7.2, C22): what this
 * server's role turns on, read once, so startup steps and the HTTP layer read
 * the policy rather than the role.
 *
 * It reads `currentServerRole()` (`lib/server-role.ts`, the only reader of
 * `DORKOS_SERVER_ROLE`) and the bind host `env.ts` settled. `env.ts` keeps its
 * rules: it refuses `DORKOS_ALLOW_INSECURE_BIND` for any role but `computer`
 * and rewrites `DORKOS_HOST` to loopback for `agent-computer`; the policy
 * carries their result and never re-decides them.
 *
 * Branches inside routes, services and the request classifier still read the
 * role through `services/core/server-role/role-checks.ts`; DOR-4927 moves them.
 *
 * @module startup/compose/role-policy
 */
import { env } from '../../env.js';
import { currentServerRole, type ServerRole } from '../../lib/server-role.js';

/** What a server's role turns on. Frozen: a server never changes what it is. */
export interface ServerRolePolicy {
  /** The role the policy was read from. */
  readonly role: ServerRole;
  /** A hub: a person's own DorkOS in the cloud, where every request is remote. */
  readonly isHub: boolean;
  /** A sealed agent computer: a hub's agents work here and no person signs in. */
  readonly isAgentComputer: boolean;
  /** A person's own computer, the only role with person-facing behaviour of its own. */
  readonly isPersonalComputer: boolean;
  /** Whether the scheduler starts; a sealed agent computer takes its work from its hub. */
  readonly runsSchedules: boolean;
  /** Whether the server listens on loopback whatever `DORKOS_HOST` asked (agent computer). */
  readonly loopbackOnly: boolean;
  /** Whether `DORKOS_ALLOW_INSECURE_BIND` may be set at all; `env.ts` refuses it elsewhere. */
  readonly allowsInsecureBind: boolean;
  /** The host the server binds, as `env.ts` settled it (loopback on an agent computer). */
  readonly bindHost: string;
}

/** What the policy is read from: the role and the bind host `env.ts` settled. */
export interface ServerRolePolicySource {
  /** The server's role, from `currentServerRole()`. */
  role: ServerRole;
  /** `env.DORKOS_HOST` after `env.ts`'s rewrite. */
  host: string;
}

/**
 * Build the frozen policy for one role and bind host.
 *
 * @param source - The role and the bind host to read the policy from.
 */
export function readServerRolePolicy(source: ServerRolePolicySource): ServerRolePolicy {
  const { role, host } = source;
  const isAgentComputer = role === 'agent-computer';
  return Object.freeze({
    role,
    isHub: role === 'hub',
    isAgentComputer,
    isPersonalComputer: role === 'computer',
    runsSchedules: !isAgentComputer,
    loopbackOnly: isAgentComputer,
    allowsInsecureBind: role === 'computer',
    bindHost: host,
  });
}

let read: ServerRolePolicy | undefined;

/**
 * The policy this server runs under, read on first use and kept.
 *
 * The role is fixed for the life of the process (`lib/server-role.ts`), so a
 * running server reads it once. The role is still compared on each call
 * because tests set a different role per case in one module instance; a new
 * role there reads a new policy instead of returning a stale one.
 */
export function serverRolePolicy(): ServerRolePolicy {
  const role = currentServerRole();
  if (read?.role !== role) read = readServerRolePolicy({ role, host: env.DORKOS_HOST });
  return read;
}
