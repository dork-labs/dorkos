/**
 * The owner's door onto pull requests' states (DOR-5458): open, merged or closed, for the app's
 * lists. Person-only, behind the account-decision bar, with no MCP surface: what the work graph's
 * tools tell agents doesn't change.
 *
 * @module services/connectors/pull-request-states/pull-request-state-capability
 */
import { z } from 'zod';
import {
  PULL_REQUEST_STATES_MAX_REFS,
  PullRequestStatesSchema,
} from '@dorkos/shared/pull-request-states';
import {
  defineCapability,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import {
  OWNER_BAR,
  PERSON_ONLY_NOTE,
  connectionOwnerDepsOf,
  heldTo,
  ownerOf,
} from '../resources/owner-capabilities.js';
import { orUnknownFailure } from '../unknown-failure.js';

/** The longest `refs` taken: fifty of the longest GitHub names. */
const MAX_REFS_TEXT = 8_000;

/** `connectors.pull_request_states`: whether pull requests are open, merged or closed. */
const pullRequestStatesCapability = defineCapability({
  id: 'connectors.pull_request_states',
  title: 'See whether pull requests are open, merged or closed',
  description:
    'Whether each pull request is open, merged or closed, read through the owner’s connected ' +
    'GitHub account. Only pull requests a chat here is linked to. One it can’t tell is left out, ' +
    'so with no GitHub account the list is empty. Only the owner of this DorkOS.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({
    refs: z
      .string()
      .min(1)
      .max(MAX_REFS_TEXT)
      .refine((text) => text.split(',').length <= PULL_REQUEST_STATES_MAX_REFS, {
        message: `At most ${PULL_REQUEST_STATES_MAX_REFS} pull requests at a time.`,
      })
      .describe(
        `Up to ${PULL_REQUEST_STATES_MAX_REFS} pull requests, each \`owner/repo#number\`, with commas between.`
      ),
    agentId: z
      .string()
      .min(1)
      .optional()
      .describe('The agent the list is about. Its GitHub access is tried first.'),
    chatId: z
      .string()
      .min(1)
      .optional()
      .describe('The chat the list is about. Its agent’s GitHub access is tried first.'),
  }),
  output: PullRequestStatesSchema,
  surfaces: {
    http: { method: 'get', path: '/api/connectors/pull-request-states', ...OWNER_BAR },
  },
  invoke: async (deps, { refs, agentId, chatId }, context) => {
    const reader = connectionOwnerDepsOf(deps).pullRequestStates;
    const owner = ownerOf(context);
    const states = reader
      ? await orUnknownFailure('connectors.pull_request_states', () =>
          reader.read(owner, refs.split(','), { agentId, chatId })
        )
      : [];
    return heldTo(PullRequestStatesSchema, { states });
  },
});

/** The pull request states door, served on `/api/connectors` by the mount. */
export const connectionPullRequestDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: connectionOwnerDepsOf,
  capabilities: [pullRequestStatesCapability],
};
