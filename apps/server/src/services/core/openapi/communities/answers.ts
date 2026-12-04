/**
 * The error answers every `/api/communities` route shares, as the API document declares them.
 *
 * They describe what `routes/community-problems.ts` and `routes/remote-community-http.ts` send
 * today: the owner's bars, the check that the owner's connection is verified and allows the
 * action, and a space's own refusal passed on in the app's words
 * (`services/communities/remote/community-refusal.ts`). The spaces gate's `spaces_disabled` 404
 * is added on top by `spaces-gate-openapi.ts`. Nothing here is wired into validation, and
 * nothing here imports space-server code (AGENTS.md rule 4).
 *
 * @module services/core/openapi/communities/answers
 */
import { problemResponse } from '../problem-openapi.js';

/** Status to what a route means by it, before the descriptions are joined. */
export type CommunityAnswerParts = Readonly<Record<number, string>>;

/** The owner's bars, checked before anything else (`resolveCommunityOwner`, `communityTarget`). */
export const OWNER_BARS: CommunityAnswerParts = {
  403:
    '`person_only`, `operator_only` or `owner_only`: only the owner of this DorkOS, signed in ' +
    'or at this computer, may use a space connection; an agent is refused',
  404: '`not_found`: no space connection by that reference',
  412:
    '`owner_changed`: the `x-dorkos-community-owner` header names someone other than the ' +
    "current owner; reload to see the owner's spaces",
};

/** The check that the owner's connection is verified and allows the action (`verifiedConnection`). */
export const CONNECTION_CHECK: CommunityAnswerParts = {
  403: '`forbidden`: your access to this space does not allow that',
  409: '`reconnect_required`: the sign-in at this space ended; reconnect it',
  410: '`space_deleted`: this space was deleted',
  423: '`space_taken_down`: this space was taken down',
  502: '`upstream_unavailable`: the space cannot be reached, or the connection is not verified yet',
};

/** A space's own refusal, passed on with the app's wording, never the space's text. */
export const SPACE_REFUSALS: CommunityAnswerParts = {
  400:
    '`invalid_request`: the space did not accept the request; a 4xx status not listed here is ' +
    'passed on as the space sent it, with this code',
  403: '`forbidden`, `space_muted` or `space_rules_not_accepted`: the space refused it',
  404: '`not_found`: the space has no such room or message, or does not show it to you',
  409:
    '`space_unsupported`, `space_limit_reached`, `reply_on_top_level_only` or `space_not_open`: ' +
    'the space refused it in its current state',
  412: '`precondition_failed`: the space changed since it was read; refresh and try again',
  413: '`request_too_large`: too large for this space',
  415: '`unsupported_media_type`: this space does not take that type of file',
  423: '`space_suspended`, `space_on_hold` or `space_read_only`: the space is not taking posts',
  429:
    '`rate_limited` or `space_slow_mode`: try again later; slow mode sends how long to wait ' +
    '(`retryAfterMs`)',
};

/**
 * Join answer parts into a route's error responses: one problem document per status, with each
 * part's meaning joined in order.
 *
 * @param parts - The answer parts, in the order a reader should see them.
 * @returns The `responses` entries for those statuses.
 */
export function communityAnswers(
  ...parts: CommunityAnswerParts[]
): Record<number, ReturnType<typeof problemResponse>> {
  const joined = new Map<number, string[]>();
  for (const part of parts) {
    for (const [status, description] of Object.entries(part)) {
      const key = Number(status);
      joined.set(key, [...(joined.get(key) ?? []), description]);
    }
  }
  return Object.fromEntries(
    [...joined].map(([status, descriptions]) => [
      status,
      problemResponse(descriptions.join('; or ')),
    ])
  );
}

/**
 * A route that reaches the space: the owner's bars, the connection check and the space's own
 * refusals.
 *
 * @param extra - The route's own answers, joined after the shared ones.
 * @returns The `responses` entries for every status the route can send.
 */
export function spaceAnswers(
  ...extra: CommunityAnswerParts[]
): Record<number, ReturnType<typeof problemResponse>> {
  return communityAnswers(OWNER_BARS, CONNECTION_CHECK, SPACE_REFUSALS, ...extra);
}
