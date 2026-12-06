/**
 * OpenAPI entries for `api.forward` (DOR-3325): a mini app's page forwards
 * what the person typed to an agent they allowed, and reads the agent's
 * answers back (`routes/extensions-forward.ts`). These entries describe what
 * the routes answer; they validate nothing. The routes move onto capabilities
 * in DOR-5549.
 *
 * @module services/core/openapi/extensions/forward-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import {
  FORWARD_ITEM_ID_MAX_CHARS,
  FORWARD_ITEM_TITLE_MAX_CHARS,
  FORWARD_STAMPS_MAX,
  FORWARD_TEXT_MAX_CHARS,
} from '@dorkos/extension-api';
import { FORWARD_ITEM_ID_PATTERN } from '@dorkos/shared/chat-messages';
import { PROBLEM_CONTENT_TYPE, ProblemSchema } from '@dorkos/shared/problem';
import { StepUpRequiredBodySchema } from '@dorkos/shared/step-up';
import { problemResponse as error } from '../problem-openapi.js';

/** Mirrors `FORWARD_AGENTS_MAX` (`services/extensions/forward/person-forward.ts`). */
const FORWARD_AGENTS_MAX = 20;
/** Mirrors `FORWARD_REPLIES_MAX` (`services/extensions/forward/person-forward.ts`). */
const FORWARD_REPLIES_MAX = 20;

const TAGS = ['Extensions'];

const json = <T extends z.ZodType>(schema: T) => ({ 'application/json': { schema } });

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

/** The mini app checks every route here but the agent list makes. */
const APP_CHECKS =
  'The mini app must be installed, turned on, and ask to forward ' +
  '(`"capabilities": { "forward": true }` in its manifest).';

const extensionIdParam = z.object({ id: z.string().describe('The mini app’s id.') });

const clientIdHeader = z.object({
  'x-client-id': z
    .string()
    .min(1)
    .describe('The id of the app window making the call. A held comment answers only to it.'),
});

const ForwardAgentSchema = z
  .object({ id: z.string(), name: z.string().describe('Its name, as DorkOS shows it.') })
  .openapi('ExtensionForwardAgent');

const NamedAgentSchema = ForwardAgentSchema.extend({
  handle: z.string().describe('The name it was registered under, which it cannot change itself.'),
}).openapi('ExtensionForwardNamedAgent');

const ForwardReceiptSchema = z
  .object({
    id: z.string().describe('The forward’s id. Read its answers with it.'),
    agent: ForwardAgentSchema,
    sentAt: z.string().describe('ISO-8601 time it was posted.'),
  })
  .openapi('ExtensionForwardReceipt');

const ForwardBodySchema = z
  .object({
    text: z
      .string()
      .min(1)
      .max(FORWARD_TEXT_MAX_CHARS)
      .describe('Exactly what the person typed. Not only spaces.'),
    itemId: z
      .string()
      .min(1)
      .max(FORWARD_ITEM_ID_MAX_CHARS)
      .regex(FORWARD_ITEM_ID_PATTERN)
      .describe('The app’s own id for the item it was typed on.'),
    itemTitle: z
      .string()
      .max(FORWARD_ITEM_TITLE_MAX_CHARS)
      .optional()
      .describe('Shown to the person above the message as text quoted from the app.'),
    agentId: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('The agent to send it to. Optional when the person allowed exactly one.'),
  })
  .strict()
  .openapi('ExtensionForwardRequest');

const ForwardAgentsSchema = z
  .object({
    agents: z
      .array(NamedAgentSchema)
      .max(FORWARD_AGENTS_MAX)
      .describe('The allowed agents Mesh knows, in the order the person allowed them.'),
    missing: z
      .array(z.string())
      .describe('Ids on the list that Mesh no longer knows, so the person can remove them.'),
  })
  .openapi('ExtensionForwardAgents');

const ForwardReplySchema = z
  .object({
    id: z.string(),
    agent: ForwardAgentSchema,
    markdown: z
      .string()
      .describe(
        'What the agent wrote, as markdown with every `&` and `<` escaped and unsafe link ' +
          'targets replaced with `#`. Render it as markdown, not HTML.'
      ),
    createdAt: z.string().describe('ISO-8601 time it was posted.'),
  })
  .openapi('ExtensionForwardReply');

const ForwardStampSchema = z
  .object({
    id: z.string(),
    author: z.object({
      kind: z.literal('person'),
      name: z.string(),
      isYou: z.literal(true),
    }),
    agent: ForwardAgentSchema,
    itemId: z.string(),
    sentAt: z.string().describe('ISO-8601 time it was sent.'),
  })
  .openapi('ExtensionForwardStamp');

/** The refusals the forward bar and the mini app checks give every write here. */
const writeRefusals = {
  400: error(
    '`invalid_request`: not a valid mini app id, the mini app does not ask to forward, or the ' +
      'body failed its checks'
  ),
  403: error(
    '`person_only`: not the signed-in owner in their own window, an agent, or not a JSON body'
  ),
  404: error('`not_found`: no such mini app'),
  409: error('`not_running`: the mini app is turned off'),
  503: error('`temporarily_unavailable`: rooms or agents are not running yet; nothing was sent'),
};

/** The 403 of a write the central network list refuses (`network-level.ts`). */
const refusedOnNetwork = error(
  '`person_only`: not the signed-in owner in their own window, an agent, or not a JSON body; ' +
    '`not_from_network`: sent from another device on the network'
);

/** The refusals every read here gives. */
const readRefusals = {
  400: error('`invalid_request`: not a valid mini app id, or the mini app does not ask to forward'),
  403: error('`person_only`: not the signed-in owner in their own window, or an agent'),
  404: error('`not_found`: no such mini app'),
  409: error('`not_running`: the mini app is turned off'),
  503: error('`temporarily_unavailable`: rooms or agents are not running yet'),
};

/** The 428 a lasting grant answers while the person confirms it is them. */
const confirmFirst = {
  description:
    'Allowing a new agent waits until the person confirms it is them. Nothing has changed yet. ' +
    'Not a problem document: read `heldActionId` from the body.',
  content: json(StepUpRequiredBodySchema),
};

/** Send a comment, and allow or drop one DorkOS kept. */
function registerForwardWrites(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/extensions/{id}/forward',
    tags: TAGS,
    summary: 'Forward what the person typed in a mini app to an agent',
    description:
      'What `api.forward.send` calls. Posts the person’s words, as their own message, in their ' +
      'Direct chat with an agent they allowed for this mini app. The body may name an agent, but ' +
      'it reaches only one on the person’s list. The first time it names a registered agent that ' +
      'is not on the list, DorkOS keeps the words and answers `409 no_agent` with a `consent` ' +
      'block; the app’s host then asks the person, and allows or drops what was kept. ' +
      `${APP_CHECKS} ${FORWARD_BAR}`,
    request: {
      params: extensionIdParam,
      headers: clientIdHeader,
      body: { required: true, content: json(ForwardBodySchema) },
    },
    responses: {
      201: { description: 'Posted', content: json(ForwardReceiptSchema) },
      ...writeRefusals,
      404: error('`not_found`: no such mini app, or no agent with that id'),
      409: {
        description:
          '`not_running`: the mini app is turned off. `no_agent`: the person has not allowed ' +
          'that agent, or any. When the body named a registered agent, `consent` holds what ' +
          'DorkOS kept for the person to allow',
        content: {
          [PROBLEM_CONTENT_TYPE]: {
            schema: ProblemSchema.extend({
              consent: z
                .object({
                  id: z.string().describe('The kept comment. Single use; lapses after 10 minutes.'),
                  agent: NamedAgentSchema,
                  appName: z.string(),
                })
                .optional(),
            }),
          },
        },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/extensions/{id}/forward/pending/{pendingId}/allow',
    tags: TAGS,
    summary: 'Allow an agent and send the comment DorkOS kept',
    description:
      'Called by the app’s host, never the mini app, when the person allows the agent. Takes no ' +
      'body: DorkOS adds that one agent to the mini app’s list and sends the words it kept, so ' +
      'nothing the page says afterwards reaches the message. Only the window that sent the ' +
      'comment may allow it. Adding an agent is a lasting grant: it waits for the person to ' +
      `confirm it is them. ${APP_CHECKS} ${FORWARD_BAR}`,
    request: {
      params: extensionIdParam.extend({
        pendingId: z.string().describe('The `consent.id` the forward answered.'),
      }),
      headers: clientIdHeader,
      body: { content: json(z.object({}).strict()) },
    },
    responses: {
      201: { description: 'Allowed and posted', content: json(ForwardReceiptSchema) },
      428: confirmFirst,
      ...writeRefusals,
      400: error(
        '`invalid_request`: not a valid mini app id, the mini app does not ask to forward, or a ' +
          'body was sent'
      ),
      403: refusedOnNetwork,
      404: error(
        '`not_found`: no such mini app, nothing kept under that id for this mini app, person ' +
          'and window (or it lapsed), or the agent is gone'
      ),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/extensions/{id}/forward/pending/{pendingId}',
    tags: TAGS,
    summary: 'Drop a comment DorkOS kept',
    description:
      'Called by the app’s host when the person says no. Drops the kept words; nothing is sent. ' +
      'Answers 204 whether or not anything was still kept for this mini app, person and window. ' +
      `${APP_CHECKS} ${FORWARD_BAR}`,
    request: {
      params: extensionIdParam.extend({
        pendingId: z.string().describe('The `consent.id` the forward answered.'),
      }),
      headers: clientIdHeader,
    },
    responses: {
      204: { description: 'Dropped, or nothing was kept' },
      400: writeRefusals[400],
      403: refusedOnNetwork,
      404: writeRefusals[404],
      409: writeRefusals[409],
    },
  });
}

/** The agents a mini app may reach. */
function registerForwardAgents(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/forward-agents',
    tags: TAGS,
    summary: 'List the agents a mini app may forward to',
    description:
      'What `api.forward.agents` and Settings → Extensions read. Kept from agents, and from any ' +
      `caller not signed in as the owner in a browser. ${READ_BAR}`,
    request: { params: extensionIdParam, headers: clientIdHeader },
    responses: {
      200: { description: 'The allowed agents', content: json(ForwardAgentsSchema) },
      400: error('`invalid_request`: not a valid mini app id'),
      403: readRefusals[403],
      404: readRefusals[404],
      503: error('`temporarily_unavailable`: agents are not loaded yet'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/extensions/{id}/forward-agents',
    tags: TAGS,
    summary: 'Choose the agents a mini app may forward to',
    description:
      'Replaces the list, by agent id; `[]` removes every agent. Only agents Mesh knows. Adding ' +
      'an agent is a lasting grant: it waits for the person to confirm it is them; removing ' +
      `only goes on at once. Recorded as a settings change. ${FORWARD_BAR}`,
    request: {
      params: extensionIdParam,
      headers: clientIdHeader,
      body: {
        required: true,
        content: json(
          z
            .object({ agentIds: z.array(z.string().min(1).max(200)).max(FORWARD_AGENTS_MAX) })
            .strict()
        ),
      },
    },
    responses: {
      200: { description: 'The list now', content: json(ForwardAgentsSchema) },
      428: confirmFirst,
      400: error(
        '`invalid_request`: not a valid mini app id, the mini app does not ask to forward, or ' +
          `not \`{ agentIds }\` with at most ${FORWARD_AGENTS_MAX} ids`
      ),
      403: refusedOnNetwork,
      404: error('`not_found`: no such mini app, or no agent with one of those ids'),
      500: error('`internal_error`: agents were not loaded yet when the ids were checked'),
      503: error('`temporarily_unavailable`: agents are not loaded yet'),
    },
  });
}

/** What came back from a forward. */
function registerForwardReads(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/forward/stamps',
    tags: TAGS,
    summary: 'Read who wrote each of a mini app’s forwards',
    description:
      'What `api.forward.stamps` calls: DorkOS’s own record of each forward’s author, by id. ' +
      'Only a comment this mini app forwarded for the person asking gets a stamp; an id the app ' +
      `made up gets none. ${APP_CHECKS} ${READ_BAR}`,
    request: {
      params: extensionIdParam,
      headers: clientIdHeader,
      query: z.object({
        ids: z
          .string()
          .optional()
          .describe(`Forward ids, comma-separated, at most ${FORWARD_STAMPS_MAX}.`),
      }),
    },
    responses: {
      200: {
        description: 'The stamps, keyed by forward id. Unknown ids are left out',
        content: json(z.object({ stamps: z.record(z.string(), ForwardStampSchema) })),
      },
      ...readRefusals,
      400: error(
        '`invalid_request`: not a valid mini app id, the mini app does not ask to forward, or ' +
          `more than ${FORWARD_STAMPS_MAX} ids`
      ),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/forward/{forwardId}/replies',
    tags: TAGS,
    summary: 'Read an agent’s answers to one forward',
    description:
      `What \`api.forward.replies\` calls: the agent’s answers, oldest first, at most ` +
      `${FORWARD_REPLIES_MAX}. Empty until it answers. ${APP_CHECKS} ${READ_BAR}`,
    request: {
      params: extensionIdParam.extend({
        forwardId: z.string().describe('The receipt’s `id`.'),
      }),
      headers: clientIdHeader,
    },
    responses: {
      200: {
        description: 'The answers',
        content: json(z.object({ replies: z.array(ForwardReplySchema).max(FORWARD_REPLIES_MAX) })),
      },
      ...readRefusals,
      404: error(
        '`not_found`: no such mini app, or no such forward from it to an agent on its list'
      ),
    },
  });
}

/**
 * Register the `api.forward` routes and the forward-agents setting on the
 * OpenAPI registry.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerExtensionForwardOpenApi(registry: OpenAPIRegistry): void {
  registerForwardWrites(registry);
  registerForwardAgents(registry);
  registerForwardReads(registry);
}
