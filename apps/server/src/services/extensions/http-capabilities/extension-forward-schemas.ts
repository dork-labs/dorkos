/**
 * What the forward routes on `/api/extensions` answer (`extension-forward-capabilities.ts`).
 *
 * @module services/extensions/http-capabilities/extension-forward-schemas
 */
import { z } from 'zod';

import { FORWARD_AGENTS_MAX } from '../forward/person-forward.js';

const ForwardAgentSchema = z
  .object({ id: z.string(), name: z.string().describe('Its name, as DorkOS shows it.') })
  .openapi('ExtensionForwardAgent');

const NamedAgentSchema = ForwardAgentSchema.extend({
  handle: z.string().describe('The name it was registered under, which it cannot change itself.'),
}).openapi('ExtensionForwardNamedAgent');

/** What a sent forward answers. */
export const ForwardReceiptSchema = z
  .object({
    id: z.string().describe('The forward’s id. Read its answers with it.'),
    agent: ForwardAgentSchema,
    sentAt: z.string().describe('ISO-8601 time it was posted.'),
  })
  .openapi('ExtensionForwardReceipt');

/** The agents a mini app may forward to. */
export const ForwardAgentsSchema = z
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

/** One of the agent's answers to a forward. */
export const ForwardReplySchema = z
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

/** DorkOS's own record of who wrote a forward. */
export const ForwardStampSchema = z
  .object({
    id: z.string(),
    author: z.object({ kind: z.literal('person'), name: z.string(), isYou: z.literal(true) }),
    agent: ForwardAgentSchema,
    itemId: z.string(),
    sentAt: z.string().describe('ISO-8601 time it was sent.'),
  })
  .openapi('ExtensionForwardStamp');

/** A comment DorkOS kept for the person to allow. */
export const ConsentSchema = z.object({
  id: z.string().describe('The kept comment. Single use; lapses after 10 minutes.'),
  agent: NamedAgentSchema,
  appName: z.string(),
});
