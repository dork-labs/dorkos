/**
 * The bodies a mini app's forward and room calls take, and what each says about a bad one
 * (DOR-4978). One copy: the `mini-app` bar reads a body where the refusal is recorded
 * (`routes/mini-app-caller-doors.ts`), and the capability's input is the same schema.
 *
 * @module services/extensions/http-capabilities/extension-call-bodies
 */
import { z } from 'zod';
import {
  FORWARD_ITEM_ID_MAX_CHARS,
  FORWARD_ITEM_TITLE_MAX_CHARS,
  FORWARD_TEXT_MAX_CHARS,
} from '@dorkos/extension-api';
import { FORWARD_ITEM_ID_PATTERN } from '@dorkos/shared/chat-messages';

import { FORWARD_AGENTS_MAX } from '../forward/person-forward.js';

/** Longest reply, in characters. Mirrors `ROOM_THREAD_REPLY_MAX_CHARS`. */
const REPLY_MAX_CHARS = 20_000;

/** What `POST /api/extensions/{id}/forward` takes. */
export const ForwardBodySchema = z
  .object({
    text: z
      .string()
      .max(FORWARD_TEXT_MAX_CHARS)
      .refine((text) => text.trim().length > 0)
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
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe('The agent to send it to. Optional when the person allowed exactly one.'),
  })
  .strict();

/** What `PUT /api/extensions/{id}/forward-agents` takes. */
export const ForwardAgentsBodySchema = z
  .object({ agentIds: z.array(z.string().min(1).max(200)).max(FORWARD_AGENTS_MAX) })
  .strict();

/** The Allow takes nothing: everything comes from what DorkOS kept. */
export const EmptyBodySchema = z.object({}).strict();

/** What a reply takes. */
export const ReplyBodySchema = z
  .object({ text: z.string().trim().min(1).max(REPLY_MAX_CHARS) })
  .strict();

/** What a bad body is told, for each door that reads one. */
export const BAD_BODY = {
  forward: `Send { text, itemId }, with text of 1 to ${FORWARD_TEXT_MAX_CHARS.toLocaleString('en-US')} characters.`,
  allow: 'Allow takes no body. DorkOS sends the comment it kept.',
  forwardAgents: `Send { agentIds }, at most ${FORWARD_AGENTS_MAX}, or [] for none.`,
  reply: `Write a reply of 1 to ${REPLY_MAX_CHARS.toLocaleString('en-US')} characters.`,
} as const;
