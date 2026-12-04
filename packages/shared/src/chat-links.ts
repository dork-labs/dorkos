/**
 * Continuing a chat on another runtime (ADR `261130-135004`, spec
 * `chat-continues-on-another-runtime` part B): the shapes of
 * `GET /api/sessions/:id/continue-on-runtime` (which runtimes this chat can
 * continue on), `POST` of the same path (make the new chat), and
 * `GET /api/sessions/:id/links` (the "Continued on" and "Continued from" lines).
 *
 * @module shared/chat-links
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/**
 * Why a runtime cannot take this chat: it is not set up here, the summary
 * cannot read the old chat's runtime yet, or it declares no permission level
 * at or below this chat's.
 */
export const RuntimeMoveUnavailableSchema = z.enum(['not_ready', 'history_unreadable', 'no_mode']);

/** A reason from {@link RuntimeMoveUnavailableSchema}. */
export type RuntimeMoveUnavailable = z.infer<typeof RuntimeMoveUnavailableSchema>;

/** One runtime a started chat might continue on. */
export const RuntimeMoveTargetSchema = z
  .object({
    runtime: z.string(),
    available: z.boolean(),
    why: RuntimeMoveUnavailableSchema.optional(),
  })
  .openapi('RuntimeMoveTarget');

/** A row of {@link RuntimeMoveTargetSchema}. */
export type RuntimeMoveTarget = z.infer<typeof RuntimeMoveTargetSchema>;

/** `GET /api/sessions/:id/continue-on-runtime`. */
export const RuntimeMoveTargetsResponseSchema = z
  .object({ targets: z.array(RuntimeMoveTargetSchema) })
  .openapi('RuntimeMoveTargetsResponse');

/** `POST /api/sessions/:id/continue-on-runtime` body. */
export const ContinueOnRuntimeRequestSchema = z
  .object({ runtime: z.string().min(1) })
  .strict()
  .openapi('ContinueOnRuntimeRequest');

/** `POST /api/sessions/:id/continue-on-runtime` answer: the new chat, which has not run. */
export const ContinueOnRuntimeResponseSchema = z
  .object({ sessionId: z.string(), runtime: z.string(), cwd: z.string() })
  .openapi('ContinueOnRuntimeResponse');

/** A body of {@link ContinueOnRuntimeResponseSchema}. */
export type ContinueOnRuntimeResponse = z.infer<typeof ContinueOnRuntimeResponseSchema>;

/** Why a chat went on in a new one: a person moved it, or DorkOS did because its account was out. */
export const ChatLinkWhySchema = z
  .enum(['person', 'account_out'])
  .describe(
    '`person`: a person continued it on another runtime. `account_out`: its account was out.'
  );

/**
 * The accounts an automatic move left and went on, by their registry ids, and
 * why the first one could not take the turn (DOR-5190). The app names each
 * account the way it names accounts everywhere; the names kept from the move
 * only stand in for an account since removed. No email travels here.
 */
export const ChatLinkAccountsSchema = z
  .object({
    from: z.string().describe('The account the old chat ran on.'),
    to: z.string().describe('The account the new chat runs on.'),
    fromLabel: z
      .string()
      .nullable()
      .describe('The old account’s name when the move was made, for one since removed.'),
    toLabel: z
      .string()
      .nullable()
      .describe('The new account’s name when the move was made, for one since removed.'),
    reason: z
      .enum(['out', 'nearly-out', 'signed-out'])
      .describe('Why the old account could not take the turn.'),
  })
  .openapi('ChatLinkAccounts');

/** A body of {@link ChatLinkAccountsSchema}. */
export type ChatLinkAccounts = z.infer<typeof ChatLinkAccountsSchema>;

/**
 * `GET /api/sessions/:id/links`: where this chat came from, and where it went.
 * Bounded, never a list: at most the one chat it continues and the newest chat
 * that continues it, with a count of the others. A move because an account was
 * out (`why: 'account_out'`) keeps the runtime, so it names the accounts when
 * the run record has them.
 */
export const ChatLinksResponseSchema = z
  .object({
    continuedFrom: z
      .object({
        sessionId: z.string(),
        runtime: z.string(),
        at: z.string(),
        why: ChatLinkWhySchema,
        accounts: ChatLinkAccountsSchema.optional(),
        /** The old chat is no longer here; the link stays. */
        gone: z.boolean(),
      })
      .optional(),
    continuedOn: z
      .object({
        sessionId: z.string(),
        runtime: z.string(),
        at: z.string(),
        why: ChatLinkWhySchema,
        accounts: ChatLinkAccountsSchema.optional(),
        /** How many other chats also continue this one. */
        more: z.number().int().nonnegative(),
      })
      .optional(),
  })
  .openapi('ChatLinksResponse', {
    description:
      'Bounded, never a list: at most the one chat this one continues, and the newest chat that continues it with a count of the others.',
  });

/** A body of {@link ChatLinksResponseSchema}. */
export type ChatLinksResponse = z.infer<typeof ChatLinksResponseSchema>;
