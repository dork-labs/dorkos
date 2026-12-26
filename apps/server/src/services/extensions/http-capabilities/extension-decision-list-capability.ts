/**
 * Every open mini app decision, as the bell and the Activity inbox list them: the capability
 * mount's `GET /api/extension-decisions` (DOR-4978, once a hand route).
 *
 * The hand route asked nobody who was calling beyond the session gate, so neither does this: the
 * app and an agent read it as before. It is the person's Inbox all the same, so a program that
 * reaches only its own chats is refused it, by path and by id (`lib/program-reach/chat-doors.ts`).
 *
 * **It waits for the mini apps.** On the path the ready gate holds the request
 * (`routes/extensions-ready-gate.ts`). That gate knows paths only, so the capability waits too:
 * by id it never answers "none" from a scan that is still running. A server with no extension
 * system has nothing to wait for and lists nothing, so its domain is composed on every server.
 *
 * **`answerNeedsStepUp` is about this caller.** It is worked out from the request that arrived,
 * on the path and by id alike. A way in that cannot say where the caller is answers `true`.
 *
 * Answering one, and the follow-up offers, stay hand routes (`routes/extension-decisions.ts`).
 *
 * @module services/extensions/http-capabilities/extension-decision-list-capability
 */
import {
  ListExtensionDecisionsQuerySchema,
  ListExtensionDecisionsResponseSchema,
} from '@dorkos/shared/extension-decision-schemas';

import { logUnexpectedFailure, UNEXPECTED_FAILURE } from '../../../lib/http/unexpected-failure.js';
import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { getExtensionInbox } from '../inbox/extension-inbox.js';
import { extensionsAreReady } from './extension-person-capabilities.js';

/** What the decision list reads. */
export interface ExtensionDecisionListDeps {
  /** The extension manager whose first start is waited for; absent when none runs here. */
  readonly manager?: object;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The mini app decisions on `/api/extension-decisions` (DOR-4978). */
    extensionDecisionListDeps?: ExtensionDecisionListDeps;
  }
}

/** The deps, or a fault: the domain is composed only with them. */
function decisionListDepsOf(deps: CapabilityDeps): ExtensionDecisionListDeps {
  if (!deps.extensionDecisionListDeps) throw new Error('The decision list is unavailable.');
  return deps.extensionDecisionListDeps;
}

const refusals = ownRefusals(UNEXPECTED_FAILURE);

/** `extensions.list_inbox_decisions`: what every running mini app is asking, and waiting offers. */
const listInboxDecisionsCapability = defineCapability({
  id: 'extensions.list_inbox_decisions',
  title: 'List the decisions mini apps are asking about',
  description:
    'Open decisions raised through `ctx.inbox` by mini apps that are running, whose project ' +
    'folder exists, oldest first. `offers` holds the one-time "next time, on its own?" lines ' +
    'a person has not answered yet (they lapse after 15 minutes). `extensionId` narrows the ' +
    'decisions to one mini app. `answerNeedsStepUp` says whether a yes from this caller would ' +
    'open the "Confirm it’s you" sheet.',
  tier: 'observe',
  area: null,
  areaNote: 'the questions mini apps ask a person, as their hand route served them',
  input: ListExtensionDecisionsQuerySchema,
  output: ListExtensionDecisionsResponseSchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extension-decisions',
      query: ['extensionId'],
      callerFacts: ['atThisComputer', 'goesOnWithoutSheet'],
    },
  },
  invoke: async (deps, { extensionId }, context) => {
    const { manager } = decisionListDepsOf(deps);
    if (manager) await extensionsAreReady(manager);
    try {
      const inbox = getExtensionInbox();
      if (!inbox) {
        const code = 'EXTENSION_INBOX_NOT_READY';
        throw new CapabilityToolError({ code, error: code });
      }
      const caller = context.request?.callerFacts;
      return {
        // Every yes away from this computer is held (no extension declares its effect yet).
        decisions: inbox.listOpen(extensionId).map((decision) => ({
          ...decision,
          answerNeedsStepUp: caller?.atThisComputer !== true,
        })),
        // An offer is lasting, so it is held at the desk too unless no sheet could answer there.
        offers: inbox.pendingOffers().map((offer) => ({
          ...offer,
          answerNeedsStepUp: caller?.goesOnWithoutSheet !== true,
        })),
      };
    } catch (error) {
      if (error instanceof CapabilityToolError) throw error;
      logUnexpectedFailure('extensions.list_inbox_decisions', error);
      throw refusals.refuse('UNEXPECTED_FAILURE');
    }
  },
});

/** The decision list, served on `/api/extension-decisions` by the mount on every server. */
export const extensionDecisionListDomain: CapabilityDomain = {
  name: 'extensions',
  assertDeps: decisionListDepsOf,
  capabilities: [listInboxDecisionsCapability],
};
