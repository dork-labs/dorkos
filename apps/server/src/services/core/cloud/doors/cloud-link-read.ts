/**
 * The live link flow between this computer and a DorkOS account, as the capability the mount
 * serves on `GET /api/cloud/account-link` (DOR-4978): the same answer the hand route had.
 *
 * **Open to every caller, like the account's other reads, except for the code itself.** A code
 * waiting for approval links this computer to whichever account approves it, so only the person
 * who may start a link is shown it, and the name a link would send, which only that person needs.
 * The reader the account routes install (`routes/cloud.ts`) decides that from the real request.
 * Everyone else, and a call from below the mount, gets the state without them. On an agent
 * computer the account is the hub's, and this id is refused on every door (`HUB_ACCOUNT_READS`).
 * There is no MCP tool.
 *
 * @module services/core/cloud/doors/cloud-link-read
 */
import { z } from 'zod';
import type { CloudLinkStatus } from '@dorkos/shared/cloud-schemas';

import {
  logUnexpectedFailure,
  UNEXPECTED_FAILURE,
} from '../../../../lib/http/unexpected-failure.js';
import {
  defineCapability,
  ownRefusals,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import type { CapabilityRequestFacts } from '../../capabilities/context/request-facts.js';
import { CloudLinkStatusSchema } from './cloud-door-schemas.js';

/** Reads the link flow's state as this caller may see it; no request means a call below the mount. */
type AccountLinkReader = (request: CapabilityRequestFacts | undefined) => CloudLinkStatus;

/** The running server's reader, installed by the account routes (`routes/cloud.ts`). */
let wired: AccountLinkReader | undefined;

/**
 * Install the running server's way to read the link flow. The account routes install it when they
 * load, as the tunnel routes do theirs.
 *
 * @param next - Reads the state, leaving out what this caller may not see.
 */
export function setAccountLinkReader(next: AccountLinkReader): void {
  wired = next;
}

const refusals = ownRefusals({ ...UNEXPECTED_FAILURE });

/** `cloud.get_account_link`: where linking this computer stands. */
const getAccountLink = defineCapability({
  id: 'cloud.get_account_link',
  title: 'Read where linking this computer to a DorkOS account stands',
  description:
    'The live link flow: whether this computer is linked, waiting for approval, or neither. ' +
    'The codes of a flow waiting for approval, and the name a new link would send, are shown ' +
    'only to the person who may start one; every other caller gets the state without them.',
  tier: 'observe',
  area: null,
  areaNote: 'reading the DorkOS account’s own link state',
  input: z.object({}),
  output: CloudLinkStatusSchema,
  surfaces: { http: { method: 'get', path: '/api/cloud/account-link' } },
  httpErrors: refusals.httpErrors,
  invoke: async (_deps, _input, context): Promise<CloudLinkStatus> => {
    try {
      if (!wired) throw new Error('The account routes have not installed their link reader yet.');
      return wired(context.request);
    } catch (err) {
      logUnexpectedFailure('cloud.get_account_link', err);
      throw refusals.refuse('UNEXPECTED_FAILURE');
    }
  },
});

/** The link flow's read, in the cloud domain. */
export const cloudLinkReadDomain: CapabilityDomain = {
  name: 'cloud',
  capabilities: [getAccountLink],
};
