import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Problem } from '@dorkos/shared/problem';

import { CapabilityToolError } from '../../../core/capabilities/capability-definition.js';
import { declaredRefusal } from '../../../core/capabilities/declarations/refusal-sentences.js';
import { RemoteCommunityRateLimitedError } from '../../remote/pairing-service.js';
import { PinnedHttpError } from '../../remote/pinned-origin.js';
import { connectionNotFoundProblem, connectionProblem } from '../connection-problem.js';
import { spaceProblem } from '../space-access.js';
import { SPACE_ERRORS } from '../space-doors.js';
import { SPACE_PROBLEM_REBUILDS, spaceProblemError } from '../space-problem-refusal.js';

/** A capability that documents every status these tests refuse with. */
const declaring = {
  input: z.object({}),
  httpErrors: {
    400: { description: 'Refused.', rebuilds: SPACE_PROBLEM_REBUILDS },
    409: { description: 'Refused.' },
    429: { description: 'Wait.' },
  },
};

/** What the mount would send for a thrown refusal. */
const sent = (error: CapabilityToolError) => declaredRefusal(declaring, error.payload, {});

describe('a refusal about a space, through a capability', () => {
  it('keeps the status, code, sentence and wait the route sent', () => {
    expect(
      sent(spaceProblemError(connectionProblem(new RemoteCommunityRateLimitedError(7))))
    ).toEqual({
      status: 429,
      code: 'rate_limited',
      detail: 'This DorkOS tried that space too often. Wait, then try again.',
      retryAfterMs: 7000,
    });
    expect(
      sent(spaceProblemError(spaceProblem(new PinnedHttpError(409, 'NESTED_THREAD'))))
    ).toEqual({
      status: 409,
      code: 'reply_on_top_level_only',
      detail: 'Replies can only go on a top-level message.',
    });
  });

  it('answers 400 when a space refuses with a status no route documents', () => {
    expect(sent(spaceProblemError(spaceProblem(new PinnedHttpError(418))))).toEqual({
      status: 400,
      code: 'invalid_request',
      detail: 'The space didn’t accept that request.',
    });
  });

  it('has every status it may use declared on the routes inside a space', () => {
    // A space's own 503 goes out as a 423 (suspended) or a 502, so those routes never send one.
    const neverSent = [503];
    const kept = Array.from({ length: 200 }, (_, index) => 400 + index).filter((status) => {
      const refusal = spaceProblemError({ ...connectionNotFoundProblem(), status });
      return (refusal.payload as { problem: Problem }).problem.status === status;
    });
    expect(kept).toContain(426);
    expect(kept.filter((status) => !(status in SPACE_ERRORS))).toEqual(neverSent);
  });

  it('sends nothing its schema does not read', () => {
    const { payload } = spaceProblemError(
      spaceProblem(new PinnedHttpError(409, 'NESTED_THREAD'))
    ) as { payload: { problem: object } };
    const { problem } = payload;
    const smuggled = { ...payload, problem: { ...problem, extensions: { token: 'x' } } };
    expect(declaredRefusal(declaring, smuggled, {})).not.toHaveProperty('extensions');
    const unknownCode = { ...payload, problem: { ...problem, code: 'toString' } };
    expect(declaredRefusal(declaring, unknownCode, {})).toBeUndefined();
  });
});
