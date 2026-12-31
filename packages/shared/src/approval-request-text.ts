/**
 * Where an approval card's request text is, and what the read behind a card
 * answers with. The value travels with the card; the text never does.
 *
 * @module shared/approval-request-text
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/**
 * Longest request text an approval keeps behind its card, in characters: a
 * Marketplace card's full list (DOR-3070), or another card's request as JSON.
 * Text past it is never cut. A Marketplace card is then not raised, and any
 * other card says `too-long` and can only be declined.
 */
export const APPROVAL_FULL_DETAIL_MAX_LENGTH = 200_000;

/** Every place a card's request text can be. Only the first two may be allowed. */
export const APPROVAL_REQUEST_TEXT = ['on-card', 'stored', 'too-long', 'missing'] as const;

/** Where a card's request text is. */
export type ApprovalRequestText = (typeof APPROVAL_REQUEST_TEXT)[number];

/** Where a card's request text is, as the card carries it. */
export const ApprovalRequestTextSchema = z
  .enum(APPROVAL_REQUEST_TEXT)
  .describe("Where the card's request text is.");

/** One part of a request: an argument, or a named text beside the arguments. */
export const ApprovalRequestFieldSchema = z
  .object({
    /** The argument's name, as the action spells it. */
    name: z.string(),
    /** Its whole value: a string as itself, anything else as indented JSON. */
    value: z.string(),
  })
  .openapi('ApprovalRequestField');

/** Response body of `GET /api/approvals/:id/full-detail`. */
export const ApprovalFullDetailResponseSchema = z
  .discriminatedUnion('kind', [
    z.object({
      /** A Marketplace card: plain text. */
      kind: z.literal('text'),
      /** Everything the approval is about, written out whole. */
      text: z.string().max(APPROVAL_FULL_DETAIL_MAX_LENGTH),
    }),
    z.object({
      /** Any other card: the request in parts, so a value never reads as a second argument. */
      kind: z.literal('fields'),
      /** Every part of the request, in order. A value whose name says secret is hidden. */
      fields: z.array(ApprovalRequestFieldSchema),
    }),
  ])
  .openapi('ApprovalFullDetailResponse');

/** Response body of `GET /api/approvals/:id/full-detail`. */
export type ApprovalFullDetailResponse = z.infer<typeof ApprovalFullDetailResponseSchema>;
