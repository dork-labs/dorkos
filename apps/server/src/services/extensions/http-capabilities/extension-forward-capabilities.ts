/**
 * `api.forward` on the capability mount (DOR-3325, DOR-4978, once hand routes): a mini app's page
 * forwards what the person typed to the agent they picked for it, as their own words.
 *
 * | Capability                      | Path                                                      |
 * | ------------------------------- | --------------------------------------------------------- |
 * | `extensions.forward`            | `POST /api/extensions/{id}/forward`                       |
 * | `extensions.allow_forward`      | `POST /api/extensions/{id}/forward/pending/{pendingId}/allow` |
 * | `extensions.drop_forward`       | `DELETE /api/extensions/{id}/forward/pending/{pendingId}` |
 * | `extensions.list_forward_stamps` | `GET /api/extensions/{id}/forward/stamps`                |
 * | `extensions.list_forward_replies` | `GET /api/extensions/{id}/forward/{forwardId}/replies`  |
 * | `extensions.get_forward_agents` | `GET /api/extensions/{id}/forward-agents`                 |
 * | `extensions.set_forward_agents` | `PUT /api/extensions/{id}/forward-agents`                 |
 *
 * **DorkOS reads the forward's body itself.** The page POSTs here directly; no extension server
 * code runs between the person's request and the post in their Direct chat, so DorkOS can tell what
 * they typed from what code made up. The body may name an agent, but it reaches only one on the
 * person's list (`extensions.forwardAgents`).
 *
 * **The first time,** a forward naming a registered agent that is not on the list answers 409
 * `no_agent` with a `consent` block: DorkOS kept the typed text, and the app's host (core client
 * code, never the extension) draws "Send {app} comments to {agent}?" with the agent's REGISTERED
 * name. Allow takes no body: DorkOS adds that one id and sends the text it kept. Nothing the
 * extension sends after the first POST reaches the message.
 *
 * **Who may call** is each door of the `mini-app` bar (`routes/mini-app-caller-doors.ts`), which
 * also records every refused try. Only their own paths answer. The network may not allow or drop a
 * kept comment, nor change the list (`network-level.ts`); a forward from it starts the agent's turn
 * at the runtime's default at most.
 *
 * Every forward writes one audit row with the mini app named, never the comment's words.
 *
 * @module services/extensions/http-capabilities/extension-forward-capabilities
 */
import { z } from 'zod';
import { FORWARD_STAMPS_MAX, type ForwardReceipt } from '@dorkos/extension-api';
import { ProblemSchema } from '@dorkos/shared/problem';

import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../core/capabilities/declarations/refusal-sentences.js';
import { logUnexpectedFailure } from '../../../lib/http/unexpected-failure.js';
import {
  FORWARD_REPLIES_MAX,
  forwardAgentsOf,
  PersonForwardError,
  setForwardAgents,
  type ForwardRequest,
  type PendingForward,
  type PersonForwards,
} from '../forward/person-forward.js';
import {
  EmptyBodySchema,
  ForwardAgentsBodySchema,
  ForwardBodySchema,
} from './extension-call-bodies.js';
import {
  extensionCallDepsOf,
  listedIds,
  personCallerOf,
  type AuditedApp,
  type ExtensionCallDeps,
} from './extension-call-deps.js';
import { SAFE_EXT_ID } from './extension-door-words.js';
import {
  ConsentSchema,
  ForwardAgentsSchema,
  ForwardReceiptSchema,
  ForwardReplySchema,
  ForwardStampSchema,
} from './extension-forward-schemas.js';
import { extensionPersonDepsOf } from './extension-person-capabilities.js';
import { allowingIsHeld, POWER_HOLD_FACTS, POWER_HOLD_REFUSALS } from './extension-power-hold.js';
import { logSdkRefusal, SDK_REFUSALS, sdkDetail, sdkRefused } from './extension-sdk-refusals.js';

/** Why these need no permission area. */
const AREA_NOTE = 'the person’s own words through one mini app, which no agent may send or read';

/** Who may call a forward write, said once. */
const FORWARD_BAR =
  'Behind the forward bar: only the signed-in owner of this DorkOS, from their own window of ' +
  'the app (a trusted `Origin` and the window’s `X-Client-Id`), with a browser session the ' +
  'login gate checked and a JSON body. A relayed request, an agent, another site, or a request ' +
  'the gate let through without a session is refused. Every forward, and every refused one, ' +
  'writes an audit row naming the mini app.';

/** Who may call a forward read, said once. */
const READ_BAR =
  'Only the signed-in owner, from their own window of the app (the window’s `X-Client-Id`, and ' +
  'a same-origin request): never a relayed request, an agent or another site.';

/** The mini app checks every one of these but the agent list makes. */
const APP_CHECKS =
  'The mini app must be installed, turned on, and ask to forward ' +
  '(`"capabilities": { "forward": true }` in its manifest).';

const id = z.string().regex(SAFE_EXT_ID).describe('The mini app’s id.');
const pendingId = z.string().describe('The `consent.id` the forward answered.');

const refusals = ownRefusals({
  ...SDK_REFUSALS,
  ...POWER_HOLD_REFUSALS,
  FORWARD_NOT_SENT: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'The comment was not sent. Try again.',
    when: 'the comment could not be sent; try again',
  },
  FORWARD_FAILED: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'DorkOS could not do that. Try again.',
    when: 'DorkOS could not do that; try again',
  },
  FORWARD_NOT_WAITING: {
    status: 404,
    code: 'not_found',
    detail: 'That comment is no longer waiting. Send it again.',
    when: 'nothing is kept under that id for this mini app, person and window, or it lapsed',
  },
  FORWARD_NO_SUCH_AGENT: {
    status: 404,
    code: 'not_found',
    detail: 'There is no agent with that id here.',
    when: 'no agent has one of those ids',
  },
  FORWARD_TOO_MANY_STAMPS: {
    status: 400,
    code: 'invalid_request',
    detail: `Ask about at most ${FORWARD_STAMPS_MAX} forwards at once.`,
    when: `more than ${FORWARD_STAMPS_MAX} ids`,
  },
});

/** The first forward to an agent the person has not allowed: refused, with the comment kept. */
const NEEDS_CONSENT = 'FORWARD_NEEDS_CONSENT';
const NeedsConsentSchema = z.object({ consent: ConsentSchema });

/** Read that refusal back for the mount (`httpErrors.rebuilds`). */
function needsConsent(payload: unknown): RebuiltRefusal | undefined {
  const read = NeedsConsentSchema.safeParse(payload);
  return read.success
    ? {
        status: 409,
        code: 'no_agent',
        detail: sdkDetail('no_agent'),
        extensions: { consent: read.data.consent },
      }
    : undefined;
}

/** What a forward read or list change that failed answers. */
function failed(capabilityId: string, error: unknown): CapabilityToolError {
  if (error instanceof CapabilityToolError) return error;
  if (error instanceof PersonForwardError) return sdkRefused(error, refusals.refuse);
  logUnexpectedFailure(capabilityId, error);
  return refusals.refuse('FORWARD_FAILED');
}

/** Send one forward and record it; a refusal and a failure are recorded too. */
function send(
  { audit }: ExtensionCallDeps,
  capabilityId: string,
  app: AuditedApp,
  run: () => { receipt: ForwardReceipt; itemId: string },
  onRefused?: (error: PersonForwardError) => CapabilityToolError | undefined
): ForwardReceipt {
  try {
    const { receipt, itemId } = run();
    const { id: forwardId, agent } = receipt;
    audit.forward(app, 'ok', undefined, { forwardId, agentId: agent.id, itemId });
    return receipt;
  } catch (error) {
    if (error instanceof PersonForwardError) {
      audit.forward(app, 'refused', error.code);
      throw onRefused?.(error) ?? sdkRefused(error, refusals.refuse);
    }
    logUnexpectedFailure(capabilityId, error);
    audit.forward(app, 'failed');
    throw refusals.refuse('FORWARD_NOT_SENT');
  }
}

/** The refusal that keeps a comment for the person's Allow, when it named a registered agent. */
function keepForConsent(
  forwards: PersonForwards,
  request: ForwardRequest,
  error: PersonForwardError
): CapabilityToolError | undefined {
  if (error.code !== 'no_agent' || error.suggestedAgentId === undefined) return undefined;
  // Kept here, so the Allow sends exactly these words and nothing the extension says afterwards.
  const consent: PendingForward = forwards.hold(request, error.suggestedAgentId);
  logSdkRefusal(error);
  return new CapabilityToolError({
    code: NEEDS_CONSENT,
    error: sdkDetail('no_agent'),
    consent,
  });
}

/** `extensions.forward`: send what the person typed to an agent they allowed. */
const forwardCapability = defineCapability({
  id: 'extensions.forward',
  title: 'Forward what the person typed in a mini app to an agent',
  description:
    'What `api.forward.send` calls. Posts the person’s words, as their own message, in their ' +
    'Direct chat with an agent they allowed for this mini app. The body may name an agent, but ' +
    'it reaches only one on the person’s list. The first time it names a registered agent that ' +
    'is not on the list, DorkOS keeps the words and answers `409 no_agent` with a `consent` ' +
    'block; the app’s host then asks the person, and allows or drops what was kept. ' +
    `${APP_CHECKS} ${FORWARD_BAR}`,
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  network: 'handler-rules',
  input: z.object({ id, comment: ForwardBodySchema }),
  output: ForwardReceiptSchema,
  httpErrors: {
    ...refusals.httpErrors,
    409: {
      ...refusals.httpErrors[409],
      description:
        '`not_running`: the mini app is turned off. `no_agent`: the person has not allowed ' +
        'that agent, or any. When the body named a registered agent, `consent` holds what ' +
        'DorkOS kept for the person to allow.',
      schema: ProblemSchema.extend({ consent: ConsentSchema.optional() }),
      rebuilds: { [NEEDS_CONSENT]: needsConsent },
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/{id}/forward',
      success: 201,
      callerBar: 'mini-app',
      miniAppDoor: 'forward-send',
      bodyField: 'comment',
    },
  },
  invoke: async (deps, { id: appId, comment }, { miniApp }) => {
    const calls = extensionCallDepsOf(deps);
    const { forwards } = calls;
    const { appName, author, viewer, clientId, turnHeld } = personCallerOf(miniApp);
    const request: ForwardRequest = {
      extensionId: appId,
      appName,
      viewer: author,
      ...comment,
      // The person's Direct chat, so a comment that doesn't prove them is held there the way any
      // other unproven message is (DOR-3088 G2). A request that says neither is held.
      ...(turnHeld === false ? {} : { bound: 'runtime-default' as const }),
      clientId,
    };
    return send(
      calls,
      'extensions.forward',
      { id: appId, name: appName },
      () => ({ receipt: forwards.forward(request, viewer()), itemId: comment.itemId }),
      (error) => keepForConsent(forwards, request, error)
    );
  },
});

/** `extensions.allow_forward`: allow the agent, and send the comment DorkOS kept. */
const allowForwardCapability = defineCapability({
  id: 'extensions.allow_forward',
  title: 'Allow an agent and send the comment DorkOS kept',
  description:
    'Called by the app’s host, never the mini app, when the person allows the agent. Takes no ' +
    'body: DorkOS adds that one agent to the mini app’s list and sends the words it kept, so ' +
    'nothing the page says afterwards reaches the message. Only the window that sent the ' +
    'comment may allow it. Adding an agent is a lasting grant: it waits for the person to ' +
    `confirm it is them (\`428\`). ${APP_CHECKS} ${FORWARD_BAR}`,
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id, pendingId, nothing: EmptyBodySchema.optional() }),
  output: ForwardReceiptSchema,
  httpErrors: refusals.httpErrors,
  stepUpHold: {
    action: 'extension.grant',
    readsRequest: true,
    when: ({ id: appId, pendingId: kept }, deps, { request, miniApp }) => {
      const { author, clientId } = personCallerOf(miniApp);
      const { forwards } = extensionCallDepsOf(deps);
      if (!forwards.pendingGrant(appId, author, kept, clientId)) {
        throw refusals.refuse('FORWARD_NOT_WAITING');
      }
      return allowingIsHeld(request, refusals.refuse);
    },
    // Bound to the whole kept comment, read again on the confirm.
    statement: (deps, { id: appId, pendingId: kept }, { miniApp }) => {
      const { appName, author, clientId } = personCallerOf(miniApp);
      const { forwards } = extensionCallDepsOf(deps);
      const current = () => ({
        effect: 'extension-forward-agent',
        snapshot: forwards.pendingGrant(appId, author, kept, clientId),
      });
      const worked = current();
      return {
        target: appId,
        input: worked,
        reason: `Allow ${appName} to reach this agent.`,
        boundTo: { worked, current },
      };
    },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/extensions/{id}/forward/pending/{pendingId}/allow',
      success: 201,
      callerBar: 'mini-app',
      miniAppDoor: 'forward-allow',
      bodyField: 'nothing',
      callerFacts: POWER_HOLD_FACTS,
      stepUp: { kind: 'hold' },
    },
  },
  invoke: async (deps, { id: appId, pendingId: kept }, { miniApp }) => {
    const calls = extensionCallDepsOf(deps);
    const { forwards } = calls;
    const { appName, author, viewer, clientId } = personCallerOf(miniApp);
    return send(calls, 'extensions.allow_forward', { id: appId, name: appName }, () => {
      const { itemId, ...receipt } = forwards.allow(appId, author, kept, clientId, viewer());
      return { receipt, itemId };
    });
  },
});

/** `extensions.drop_forward`: the person said no, so forget the kept comment. */
const dropForwardCapability = defineCapability({
  id: 'extensions.drop_forward',
  title: 'Drop a comment DorkOS kept',
  description:
    'Called by the app’s host when the person says no. Drops the kept words; nothing is sent. ' +
    'Answers 204 whether or not anything was still kept for this mini app, person and window. ' +
    `${APP_CHECKS} ${FORWARD_BAR}`,
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id, pendingId }),
  output: z.null(),
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/extensions/{id}/forward/pending/{pendingId}',
      success: 204,
      callerBar: 'mini-app',
      miniAppDoor: 'forward-drop',
    },
  },
  invoke: async (deps, { id: appId, pendingId: kept }, { miniApp }) => {
    const { author, clientId } = personCallerOf(miniApp);
    extensionCallDepsOf(deps).forwards.decline(appId, author, kept, clientId);
    return null;
  },
});

/** `extensions.list_forward_stamps`: DorkOS's own record of who wrote each forward. */
const listForwardStampsCapability = defineCapability({
  id: 'extensions.list_forward_stamps',
  title: 'Read who wrote each of a mini app’s forwards',
  description:
    'What `api.forward.stamps` calls: DorkOS’s own record of each forward’s author, by id. ' +
    'Only a comment this mini app forwarded for the person asking gets a stamp; an id the app ' +
    `made up gets none. ${APP_CHECKS} ${READ_BAR}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({
    id,
    ids: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .describe(`Forward ids, comma-separated, at most ${FORWARD_STAMPS_MAX}.`),
  }),
  output: z.object({ stamps: z.record(z.string(), ForwardStampSchema) }),
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/forward/stamps',
      callerBar: 'mini-app',
      miniAppDoor: 'forward-read',
    },
  },
  invoke: async (deps, { id: appId, ids }, { miniApp }) => {
    const { author, viewer } = personCallerOf(miniApp);
    const wanted = listedIds(ids);
    if (wanted.length > FORWARD_STAMPS_MAX) throw refusals.refuse('FORWARD_TOO_MANY_STAMPS');
    try {
      const { forwards } = extensionCallDepsOf(deps);
      return { stamps: forwards.stamps(appId, author, viewer(), wanted) };
    } catch (error) {
      throw failed('extensions.list_forward_stamps', error);
    }
  },
});

/** `extensions.list_forward_replies`: the agent's answers to one forward. */
const listForwardRepliesCapability = defineCapability({
  id: 'extensions.list_forward_replies',
  title: 'Read an agent’s answers to one forward',
  description:
    `What \`api.forward.replies\` calls: the agent’s answers, oldest first, at most ` +
    `${FORWARD_REPLIES_MAX}. Empty until it answers. ${APP_CHECKS} ${READ_BAR}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id, forwardId: z.string().describe('The receipt’s `id`.') }),
  output: z.object({ replies: z.array(ForwardReplySchema).max(FORWARD_REPLIES_MAX) }),
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/forward/{forwardId}/replies',
      callerBar: 'mini-app',
      miniAppDoor: 'forward-read',
    },
  },
  invoke: async (deps, { id: appId, forwardId }, { miniApp }) => {
    const { viewer } = personCallerOf(miniApp);
    try {
      return { replies: extensionCallDepsOf(deps).forwards.replies(appId, viewer(), forwardId) };
    } catch (error) {
      throw failed('extensions.list_forward_replies', error);
    }
  },
});

/** `extensions.get_forward_agents`: the agents the person allowed. */
const getForwardAgentsCapability = defineCapability({
  id: 'extensions.get_forward_agents',
  title: 'List the agents a mini app may forward to',
  description:
    'What `api.forward.agents` and Settings → Extensions read. Kept from agents, and from any ' +
    `caller not signed in as the owner in a browser. ${READ_BAR}`,
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id }),
  output: ForwardAgentsSchema,
  httpErrors: refusals.httpErrors,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/extensions/{id}/forward-agents',
      callerBar: 'mini-app',
      miniAppDoor: 'forward-agents-read',
    },
  },
  invoke: async (deps, { id: appId }) => {
    try {
      // A listed agent that is gone still reads back, so the person can remove it.
      return extensionCallDepsOf(deps).forwards.agents(appId);
    } catch (error) {
      throw failed('extensions.get_forward_agents', error);
    }
  },
});

/** Refuse a list naming an agent Mesh doesn't know: a name or a stale id adds nothing. */
function requireRegistered(forwards: PersonForwards, agentIds: readonly string[]): void {
  if (agentIds.some((agentId) => !forwards.registered(agentId))) {
    throw refusals.refuse('FORWARD_NO_SUCH_AGENT');
  }
}

/** `extensions.set_forward_agents`: choose the agents a mini app may reach. */
const setForwardAgentsCapability = defineCapability({
  id: 'extensions.set_forward_agents',
  title: 'Choose the agents a mini app may forward to',
  description:
    'Replaces the list, by agent id; `[]` removes every agent. Only agents Mesh knows. Adding ' +
    'an agent is a lasting grant: it waits for the person to confirm it is them (`428`); ' +
    `removing only goes on at once. Recorded as a settings change. ${FORWARD_BAR}`,
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ id, list: ForwardAgentsBodySchema }),
  output: ForwardAgentsSchema,
  httpErrors: refusals.httpErrors,
  stepUpHold: {
    action: 'extension.grant',
    readsRequest: true,
    when: ({ id: appId, list: { agentIds } }, deps, { request }) => {
      requireRegistered(extensionCallDepsOf(deps).forwards, agentIds);
      const prior = forwardAgentsOf(appId);
      const widens = agentIds.some((agentId) => !prior.includes(agentId));
      return widens && allowingIsHeld(request, refusals.refuse);
    },
    statement: (deps, { id: appId, list: { agentIds } }, { miniApp }) => {
      const { manager } = extensionPersonDepsOf(deps);
      const current = () => ({
        effect: 'extension-forward-agents',
        snapshot: {
          prior: forwardAgentsOf(appId),
          requested: agentIds,
          manifest: manager.get(appId)?.manifest ?? null,
        },
      });
      const worked = current();
      return {
        target: appId,
        input: worked,
        reason: `Change which agents ${miniApp?.appName ?? appId} may reach.`,
        boundTo: { worked, current },
      };
    },
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/extensions/{id}/forward-agents',
      callerBar: 'mini-app',
      miniAppDoor: 'forward-agents',
      bodyField: 'list',
      callerFacts: POWER_HOLD_FACTS,
      stepUp: { kind: 'hold' },
    },
  },
  invoke: async (deps, { id: appId, list: { agentIds } }) => {
    const { forwards } = extensionCallDepsOf(deps);
    try {
      requireRegistered(forwards, agentIds);
      // Recorded in the audit trail as a settings change by `setForwardAgents`.
      setForwardAgents(appId, agentIds);
      return forwards.agents(appId);
    } catch (error) {
      throw failed('extensions.set_forward_agents', error);
    }
  },
});

/** `api.forward` and the forward-agents setting, served on `/api/extensions` by the mount. */
export const extensionForwardCapabilities = [
  forwardCapability,
  allowForwardCapability,
  dropForwardCapability,
  listForwardStampsCapability,
  listForwardRepliesCapability,
  getForwardAgentsCapability,
  setForwardAgentsCapability,
] as const;
