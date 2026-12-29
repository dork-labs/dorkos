/**
 * Answering what a mini app asks, served by the capability mount (DOR-4978, once hand routes):
 *
 * | Capability                       | Path                                                      |
 * | -------------------------------- | --------------------------------------------------------- |
 * | `extensions.answer_decision`     | `POST /api/extension-decisions/{id}/action`               |
 * | `extensions.answer_offer`        | `POST /api/extension-decisions/{id}/offer`                |
 * | `extensions.answer_own_decision` | `POST /api/extensions/{id}/decisions/{decisionId}/action` |
 *
 * **Only a person answers**, on every door, with no MCP tool. The bar refuses a caller that names
 * itself an agent and, with login on, anything without the person's session. It cannot tell a
 * person from an approved mini app's own page code, which shares the app's origin: that is the
 * trust a person grants when they turn one on.
 *
 * **The bell and the inbox answer as the person; a mini app's own page never does.** The third
 * door is scoped to the mini app its path names: another one's decision is `404`, the answer is
 * recorded as the mini app's, and it never carries a follow-up offer.
 *
 * **A yes waits, a no does not.** A yes from another device waits on "Confirm it's you", bound to
 * the whole stored question; an accepted offer is lasting, so it waits at this computer too, but
 * for a person with no owner account to ask. A yes over the network is refused here, on the ask
 * and again on the confirm.
 *
 * @module services/extensions/http-capabilities/extension-decision-answer-capabilities
 */
import { z } from 'zod';
import {
  DecisionActionRequestSchema,
  DecisionActionResponseSchema,
  DecisionOfferRequestSchema,
  DecisionOfferResponseSchema,
} from '@dorkos/shared/extension-decision-schemas';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDeps,
  type CapabilityHttpErrorStatus,
} from '../../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../core/capabilities/declarations/refusal-sentences.js';
import type { CapabilityRequestFacts } from '../../core/capabilities/context/request-facts.js';
import { logUnexpectedFailure } from '../../../lib/http/unexpected-failure.js';
import { logger } from '../../../lib/logger.js';
import { getExtensionInbox, type ExtensionInboxService } from '../inbox/extension-inbox.js';
import { recordSettingsChange } from '../inbox/settings-change-record.js';
import { DECISION_BAR, SAFE_EXT_ID } from './extension-door-words.js';
import { decisionListDepsOf } from './extension-decision-deps.js';
import { extensionsAreReady, readyExtensionPersonDeps } from './extension-person-capabilities.js';
import {
  allowingIsHeld,
  POWER_HOLD_FACTS,
  POWER_HOLD_REFUSALS,
  settingsChangeIsHeld,
} from './extension-power-hold.js';

/** Core's id for a decision: a ULID. */
const DECISION_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Why these need no permission area. */
const AREA_NOTE = 'a person’s own answers to what a mini app asks, which no agent may give';

const refusals = ownRefusals({
  ...POWER_HOLD_REFUSALS,
  DECISION_NOT_FOUND: {
    status: 404,
    code: 'not_found',
    detail: 'There is no such decision.',
    when: 'no such decision',
  },
  DECISION_INBOX_NOT_READY: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'The inbox isn’t ready yet. Try again in a moment.',
    when: 'the inbox is not up yet',
  },
  DECISION_NOT_WAITING: {
    status: 409,
    code: 'already_resolved',
    detail: 'This request is no longer waiting.',
    when: 'it is no longer waiting',
  },
  DECISION_BAD_ANSWER: {
    status: 400,
    code: 'invalid_request',
    detail: 'That answer doesn’t fit this question.',
    when: 'the answer does not fit the question',
  },
  DECISION_NOT_ACCEPTED: {
    status: 400,
    code: 'invalid_request',
    detail: 'That answer wasn’t accepted.',
    when: 'the answer was not accepted',
  },
  DECISION_SETTLED: {
    status: 409,
    code: 'already_resolved',
    detail: 'This was already settled.',
    when: 'it was settled before this answer',
  },
  DECISION_NOT_RUNNING: {
    status: 409,
    code: 'not_running',
    detail: 'That extension isn’t running right now.',
    when: 'the mini app is not running',
  },
  DECISION_STALE: {
    status: 412,
    code: 'precondition_failed',
    detail: 'This question changed. Take another look.',
    when: 'the question changed since the person saw it',
  },
  DECISION_OFFER_GONE: {
    status: 409,
    code: 'already_resolved',
    detail: 'That offer is no longer open.',
    when: 'the offer was used, dismissed or is too old',
  },
  DECISION_BUSY: {
    status: 409,
    code: 'conflict',
    detail: 'The extension is still working on this. Try again soon.',
    when: 'the mini app is still working on it',
  },
  DECISION_PROJECT_GONE: {
    status: 409,
    code: 'conflict',
    detail: 'That project is no longer available.',
    when: 'the offer’s project went away',
  },
  DECISION_CHANGED: {
    status: 409,
    code: 'conflict',
    detail: 'That changed meanwhile. Take another look.',
    when: 'something changed meanwhile',
  },
  DECISION_OFFER_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t change that. Try again.',
    when: 'the change could not be made; try again',
  },
  DECISION_NOT_SAVED: {
    status: 500,
    code: 'internal_error',
    detail: 'The answer wasn’t saved. Try again.',
    when: 'the answer could not be saved; try again',
  },
});

/** One of the refusals above. */
type RefusalKey = Parameters<typeof refusals.refuse>[0];

/** The mini app itself failed: its hand routes' own status, with the retryable code. */
const MINI_APP_FAILED = {
  DECISION_APP_TIMED_OUT: {
    status: 504,
    code: 'temporarily_unavailable',
    detail: 'The extension didn’t answer in time. Try again.',
  },
  DECISION_APP_ERROR: {
    status: 502,
    code: 'temporarily_unavailable',
    detail: 'The extension couldn’t take that. Try again.',
  },
} as const satisfies Record<string, RebuiltRefusal>;

/** What the three doors document beyond the mount's own refusals. */
const httpErrors = {
  ...refusals.httpErrors,
  502: {
    description: '`temporarily_unavailable`: the mini app could not take the answer.',
    rebuilds: { DECISION_APP_ERROR: () => MINI_APP_FAILED.DECISION_APP_ERROR },
  },
  504: {
    description: '`temporarily_unavailable`: the mini app did not answer in time.',
    rebuilds: { DECISION_APP_TIMED_OUT: () => MINI_APP_FAILED.DECISION_APP_TIMED_OUT },
  },
};

/** The inbox's refusal codes, as the refusals above. */
const BY_INBOX_CODE: ReadonlyMap<string, RefusalKey | keyof typeof MINI_APP_FAILED> = new Map([
  ['not_found', 'DECISION_NOT_FOUND'],
  ['bad_answer', 'DECISION_BAD_ANSWER'],
  ['already_resolved', 'DECISION_SETTLED'],
  ['not_running', 'DECISION_NOT_RUNNING'],
  ['stale_decision', 'DECISION_STALE'],
  ['offer_gone', 'DECISION_OFFER_GONE'],
  ['busy', 'DECISION_BUSY'],
  ['extension_timeout', 'DECISION_APP_TIMED_OUT'],
  ['extension_error', 'DECISION_APP_ERROR'],
  ['offer_project_unavailable', 'DECISION_PROJECT_GONE'],
  ['offer_failed', 'DECISION_OFFER_FAILED'],
]);

/** A code the table does not know, by its status. */
const BY_STATUS: Readonly<Partial<Record<number, RefusalKey>>> = {
  400: 'DECISION_NOT_ACCEPTED',
  404: 'DECISION_NOT_FOUND',
  409: 'DECISION_CHANGED',
} satisfies Partial<Record<CapabilityHttpErrorStatus, RefusalKey>>;

/**
 * An inbox refusal, as the door answers it: a fixed sentence for its code. The inbox's own message
 * is logged for a code nobody knows or a failure, never sent.
 */
function refused(refusal: { status: number; code: string; message: string }): CapabilityToolError {
  const known = BY_INBOX_CODE.get(refusal.code);
  if (known === undefined || known === 'DECISION_OFFER_FAILED') {
    logger.warn('[Extensions] A decision answer was refused', {
      code: refusal.code,
      why: refusal.message,
    });
  }
  const key = known ?? BY_STATUS[refusal.status] ?? 'DECISION_NOT_SAVED';
  if (key === 'DECISION_APP_TIMED_OUT' || key === 'DECISION_APP_ERROR') {
    return new CapabilityToolError({ code: key, error: MINI_APP_FAILED[key].detail });
  }
  return refusals.refuse(key);
}

/** A failure DorkOS did not expect: logged, and answered with the hand routes' sentence. */
function failed(capabilityId: string, error: unknown): CapabilityToolError {
  if (error instanceof CapabilityToolError) return error;
  logUnexpectedFailure(capabilityId, error);
  return refusals.refuse('DECISION_NOT_SAVED');
}

/** The inbox, or the refusal while it is not up. */
function inboxOf(): ExtensionInboxService {
  const inbox = getExtensionInbox();
  if (!inbox) throw refusals.refuse('DECISION_INBOX_NOT_READY');
  return inbox;
}

/** Wait for the mini apps, where this server runs any, and refuse an id no decision has. */
async function readyForAnswer(deps: CapabilityDeps, id: string) {
  const ready = decisionListDepsOf(deps);
  if (ready.manager) await extensionsAreReady(ready.manager);
  if (!DECISION_ID.test(id)) throw refusals.refuse('DECISION_NOT_FOUND');
  return ready;
}

/** Whether a yes to a question is held: from any other device, and never from the network. */
function yesIsHeld(request: CapabilityRequestFacts | undefined): boolean {
  // The network is refused first, wherever the caller seems to be.
  if (request?.fromNetwork !== false) throw refusals.refuse('EXTENSION_YES_FROM_NETWORK');
  return settingsChangeIsHeld(request, refusals.refuse);
}

/**
 * What the sheet shows for one held yes, and what it is bound to: the whole stored question or
 * offer, read again on the confirm.
 *
 * @param id - The decision.
 * @param kind - A yes to the question, or to its follow-up offer.
 * @param extensionId - The mini app whose own page asks, when it does.
 */
function statementFor(id: string, kind: 'decision' | 'offer', extensionId?: string) {
  const inbox = inboxOf();
  const view = inbox.stepUpView(id, kind, extensionId);
  if (!view) throw refusals.refuse(extensionId ? 'DECISION_NOT_FOUND' : 'DECISION_NOT_WAITING');
  return {
    target: id,
    input: { id, kind, hash: view.hash },
    reason: view.reason,
    boundTo: {
      worked: view.identityHash,
      current: () => inbox.stepUpView(id, kind, extensionId)?.identityHash ?? null,
      shownHash: view.hash,
    },
  };
}

/** The bar, audience and hold all three doors declare. */
const ANSWER_DOOR = {
  method: 'post',
  audience: 'person',
  callerBar: 'person',
  personCopy: DECISION_BAR,
  callerFacts: POWER_HOLD_FACTS,
  stepUp: { kind: 'hold' },
} as const;

/** What an answer that does not fit the shape is told, with the failure's `issues`. */
const BAD_ACTION = {
  detail: 'Send an action, and keep notes under 2000 characters.',
  issues: true,
} as const;

/** `extensions.answer_decision`: a person answers in the bell or the inbox. */
const answerDecisionCapability = defineCapability({
  id: 'extensions.answer_decision',
  title: 'Answer what a mini app asked',
  description:
    'Give the person’s answer to an open decision: the mini app’s own handler runs, then the ' +
    'decision is settled or kept open. `offer` is the one-time "next time, on its own?" line, if ' +
    'it made one. Send back the `revision` you were shown, so an answer to an older question is ' +
    'refused (`412`). A yes from another device waits until the person confirms it’s them ' +
    '(`428`); a no never waits. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
  input: DecisionActionRequestSchema.extend({
    id: z.string().describe('The decision’s id.'),
  }),
  output: DecisionActionResponseSchema,
  httpErrors,
  stepUpHold: {
    action: 'approval.grant',
    readsRequest: true,
    when: async ({ id, action }, deps, { request }) => {
      await readyForAnswer(deps, id);
      inboxOf();
      return action !== 'reject' && yesIsHeld(request);
    },
    statement: (_deps, { id }) => statementFor(id, 'decision'),
  },
  surfaces: {
    http: {
      ...ANSWER_DOOR,
      path: '/api/extension-decisions/{id}/action',
      inputRefusal: BAD_ACTION,
    },
  },
  invoke: async (deps, { id, ...answer }, { request }) => {
    await readyForAnswer(deps, id);
    try {
      const inbox = inboxOf();
      const outcome = await inbox.answer(id, answer, { kind: 'person' });
      if (!outcome.ok) throw refused(outcome);
      const { offer } = outcome.response;
      return {
        ...outcome.response,
        offer: offer
          ? {
              ...offer,
              requestCode: inbox.stepUpView(id, 'offer')?.requestCode,
              answerNeedsStepUp: request?.callerFacts?.goesOnWithoutSheet !== true,
            }
          : null,
      };
    } catch (error) {
      throw failed('extensions.answer_decision', error);
    }
  },
});

/** `extensions.answer_offer`: "Yes", or a quiet dismiss, on the "next time, on its own?" line. */
const answerOfferCapability = defineCapability({
  id: 'extensions.answer_offer',
  title: 'Answer a mini app’s "next time, on its own?" offer',
  description:
    'Accept or dismiss the one-time offer that follows an answer. Either way it is used up. ' +
    'Accepting is a lasting yes, so it waits until the person confirms it’s them (`428`), at ' +
    'this computer too; dismissing never waits. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
  input: DecisionOfferRequestSchema.extend({
    id: z.string().describe('The decision’s id.'),
  }),
  output: DecisionOfferResponseSchema,
  httpErrors,
  stepUpHold: {
    action: 'approval.grant-always',
    readsRequest: true,
    when: async ({ id, accept }, deps, { request }) => {
      await readyForAnswer(deps, id);
      // A lasting yes is never given from the network, said before anything about the inbox.
      const held = accept && allowingIsHeld(request, refusals.refuse);
      inboxOf();
      return held;
    },
    statement: (_deps, { id }) => statementFor(id, 'offer'),
  },
  surfaces: {
    http: {
      ...ANSWER_DOOR,
      path: '/api/extension-decisions/{id}/offer',
      inputRefusal: { detail: 'Send { accept: true | false }.', issues: true },
    },
  },
  invoke: async (deps, { id, accept }) => {
    const { activity, personActor } = await readyForAnswer(deps, id);
    try {
      const outcome = await inboxOf().answerOffer(id, accept);
      if (!outcome.ok) throw refused(outcome);
      if (outcome.settingsChanged && personActor) {
        await recordSettingsChange(activity, personActor(), outcome.settingsChanged);
      }
      return { message: outcome.message };
    } catch (error) {
      throw failed('extensions.answer_offer', error);
    }
  },
});

/** `extensions.answer_own_decision`: a mini app's own page answers one of its own decisions. */
export const answerOwnDecisionCapability = defineCapability({
  id: 'extensions.answer_own_decision',
  title: 'Answer a mini app’s decision from its own page',
  description:
    'What `api.answerDecision()` calls, for a decision this mini app raised; another one’s is ' +
    '`404`. It is recorded as answered in the mini app, never by the person, and never carries a ' +
    'follow-up offer. A yes from another device waits until the person confirms it’s them ' +
    '(`428`); a no never waits. Only a person.',
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
  input: DecisionActionRequestSchema.extend({
    id: z.string().regex(SAFE_EXT_ID).describe('The extension’s id.'),
    decisionId: z.string().describe('The decision’s id.'),
  }),
  output: DecisionActionResponseSchema,
  httpErrors,
  stepUpHold: {
    action: 'approval.grant',
    readsRequest: true,
    when: async ({ action }, deps, { request }) => {
      await readyExtensionPersonDeps(deps);
      inboxOf();
      return action !== 'reject' && yesIsHeld(request);
    },
    statement: (_deps, { id, decisionId }) => statementFor(decisionId, 'decision', id),
  },
  surfaces: {
    http: {
      ...ANSWER_DOOR,
      path: '/api/extensions/{id}/decisions/{decisionId}/action',
      inputRefusal: { ...BAD_ACTION, fields: { id: 'Use a valid extension ID.' } },
    },
  },
  invoke: async (deps, { id, decisionId, ...answer }) => {
    await readyExtensionPersonDeps(deps);
    try {
      const via = { kind: 'extension', extensionId: id } as const;
      const outcome = await inboxOf().answer(decisionId, answer, via);
      if (!outcome.ok) throw refused(outcome);
      return outcome.response;
    } catch (error) {
      throw failed('extensions.answer_own_decision', error);
    }
  },
});

/** The bell's and the inbox's own answers, served on `/api/extension-decisions` by the mount. */
export const extensionDecisionAnswerCapabilities = [
  answerDecisionCapability,
  answerOfferCapability,
] as const;
