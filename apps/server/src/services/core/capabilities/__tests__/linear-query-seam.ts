/**
 * The checked Linear query's reach (DOR-5645, Security's condition): only the agent-shell read
 * door runs an agent's query, only the sync check before a team write, or quietly after a call that
 * succeeded, runs DorkOS's own, only its own definition names the capability or the raw GraphQL action, and only the connector domain
 * registers it. Spread into the gate-bypass scan's list
 * (`gate-bypass-scan.test.ts`, through `bypass-identity.ts`), which fails on any other module.
 *
 * @module services/core/capabilities/__tests__/linear-query-seam
 */
import type { ProtectedEffect } from './bypass-identity.js';

const CAPABILITY = 'services/connectors/execution/linear-query/linear-query-capability.ts';
const AUTHORIZATION = 'services/connectors/execution/linear-query/linear-query-authorization.ts';
const SYNC_CHECK = 'services/connectors/access/team-writes/sync-check.ts';
const DOOR = 'services/connectors/agent-shell/agent-shell-capabilities.ts';

/** The query seam's effects. */
export const LINEAR_QUERY_SEAM_EFFECTS: ProtectedEffect[] = [
  {
    what: 'runs one raw Linear GraphQL query on an account the agent holds Read on, by the capability’s id',
    call: 'LINEAR_QUERY_CAPABILITY_ID',
    allowed: {
      [CAPABILITY]: 'the definition itself',
      [DOOR]: 'the shell read door: its one caller, for a body carrying `linearQuery`',
      'routes/own-path-only.ts':
        'lists the id among those `/api/capabilities/:id/invoke` answers with a 404',
    },
  },
  {
    what: 'dispatches a broker call re-checked through a checked query’s own preparer',
    call: 'executeCheckedQuery',
    allowed: {
      'services/connectors/execution/execution-broker.ts': 'the definition itself',
      [CAPABILITY]: 'the query capability (Security, DOR-5645)',
      [SYNC_CHECK]:
        'reads where an issue or comment, or a team’s newest issues, are synced, before a team write or quietly after a call that succeeded: DorkOS’s own fixed queries, as the same agent, and the answer reaches no turn',
    },
  },
  {
    what: 'mints a checked query’s own preparer, the only one the broker’s checked-query dispatch takes',
    call: 'preparerFor(',
    allowed: {
      [AUTHORIZATION]: 'the definition itself',
      [CAPABILITY]: 'the query capability, for the one call it is checking',
      [SYNC_CHECK]:
        'the sync check, before a team write or quietly after a call that succeeded, for its own fixed queries',
    },
  },
  {
    what: 'registers the checked Linear query capability',
    call: 'linearQueryCapabilitySpec',
    allowed: {
      [CAPABILITY]: 'the definition itself',
      'services/connectors/execution/execution-capabilities.ts':
        'the connector domain, which has no MCP, CLI or HTTP surface for it',
    },
  },
];

/**
 * The names that sit inside quotes, which the gate-bypass scan cannot see (it reads code with
 * strings removed): each file that may spell them. `linear-query-seam.test.ts` scans the real
 * tree's text for them.
 */
export const LINEAR_QUERY_LITERALS: ProtectedEffect[] = [
  {
    what: 'names the checked Linear query capability by its literal id',
    call: 'connectors.execute_linear_query',
    allowed: {
      [AUTHORIZATION]: 'the id its authority binding names, which the capability takes as its own',
      'services/core/capabilities/declarations/connector-door-reads.ts':
        'classes what it returns, as the census names every capability once',
    },
  },
  {
    what: 'names the raw Linear GraphQL action, which no grant holds',
    call: 'LINEAR_RUN_QUERY_OR_MUTATION',
    allowed: {
      [AUTHORIZATION]:
        'the only file that resolves it, for an own-key account, never from a caller',
    },
  },
];
