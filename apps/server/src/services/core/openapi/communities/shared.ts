/**
 * What every space connection route (`/api/community-connections`) shares in the API
 * document: who may call it, the connection's `ref`, and the refusals of the owner check
 * (`routes/community-problems.ts`, `resolveCommunityOwner`) that runs first in each one.
 *
 * These entries describe what the routes answer; they validate nothing (the routes do).
 * The spaces gate's `404 spaces_disabled` is added to every route here by
 * `spaces-gate-openapi.ts`.
 *
 * @module services/core/openapi/communities/shared
 */
import { z } from 'zod';
import { problemResponse } from '../problem-openapi.js';

/** The tag every space connection route is filed under. */
export const TAGS = ['Space connections'];

/** Who may call every route in the group, said once at the start of each description. */
export const OWNER_ONLY =
  'Only the owner of this DorkOS can call this route, as a person: with login on, from their ' +
  'signed-in browser session; with login off, at this computer. No agent can. ';

/** The connection a route is about, and the header every route reads. */
export const refParams = z.object({
  ref: z
    .string()
    .regex(/^[0-9A-Za-z][0-9A-Za-z_-]*$/)
    .openapi({
      description:
        'The connection’s local ref, as the connection list gives it. One that is not ' +
        'path-safe answers 404, like one that names no connection.',
    }),
});

/** The optional header that tells the app the owner changed since it last read. */
export const ownerHeader = z.object({
  'x-dorkos-community-owner': z
    .string()
    .optional()
    .openapi({
      description:
        'The owner id the app last read. When it no longer names the owner, the route ' +
        'answers 412 `owner_changed`.',
    }),
});

/** The owner check's refusals, which every route in the group can answer. */
export const ownerRefusals = {
  403: problemResponse(
    '`person_only` (with login on, no signed-in browser session came with the request; or an ' +
      'agent asked), `operator_only` (with login off, the caller is not at this computer), or ' +
      '`owner_only` (the caller is not the owner of this DorkOS)'
  ),
  412: problemResponse(
    '`owner_changed`: `X-DorkOS-Community-Owner` names someone who is no longer the owner. Reload'
  ),
};

/** A ref that names no connection of this owner, or is not path-safe. */
export const NOT_FOUND = '`not_found`: no connection of this owner has that ref';

/** The connection routes' answer when the space, or this computer's copy of it, fails. */
export const UPSTREAM =
  '`upstream_unavailable`: the space could not be reached, or answered in a way DorkOS ' +
  'could not use';

/** A JSON answer with a schema, for a `responses` entry. */
export const jsonAnswer = (description: string, schema: z.ZodType) => ({
  description,
  content: { 'application/json': { schema } },
});

/** A required JSON body, for a `request.body`. */
export const jsonBody = (schema: z.ZodType) => ({
  required: true,
  content: { 'application/json': { schema } },
});

/** The chain's `400` for a body that failed its checks. */
export const VALIDATION = { $ref: '#/components/responses/ValidationProblem' } as const;
