/**
 * A capability that shapes its own answer (`http.successes`, `answerHeaders`, `retryAfter`) behind
 * a "Confirm it's you" hold: the confirm reports what the call answered, exactly as a hand route's
 * held commit did, and the write runs once.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { CapabilityToolError, composeRegistry } from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

let ran = 0;
const held = defineCapability({
  id: 'testheld.write' as const,
  title: 'Change a made-up setting',
  description: 'A made-up write behind "Confirm it’s you".',
  tier: 'act',
  area: null,
  areaNote: 'a made-up setting',
  input: z.object({ then: z.enum(['made', 'empty', 'busy']) }),
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/testheld/write',
      successes: [201, 204],
      retryAfter: true,
      answerHeaders: { vary: ['Origin'], cacheControl: 'private, no-store' },
      stepUp: { kind: 'setting', subject: 'remote access' },
    },
  },
  stepUpHold: {
    action: 'extension.grant' as const,
    statement: (_deps, input) => ({ target: 'made-up', input, reason: 'Change it.' }),
  },
  invoke: async (_deps, { then }, { httpAnswer }) => {
    ran += 1;
    if (then === 'busy') {
      httpAnswer?.retryAfter(1_000);
      throw new CapabilityToolError({ code: 'NOT_FOUND', error: 'Not here.' });
    }
    httpAnswer?.status(then === 'made' ? 201 : 204);
    return { then };
  },
});
const capabilities = [held];
const registry = composeRegistry([{ name: 'testheld', capabilities }], { logger: noopLogger });
const owner = frontDoorStepUpHarness(() => [
  { path: '/', routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities }) },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
]);

beforeEach(() => {
  resetHeldStepUpsForTests();
  ran = 0;
});

const REST = '/api/testheld/write';
const INVOKE = '/api/capabilities/testheld.write/invoke';

describe('a held call that shapes its own answer', () => {
  it.each([
    [REST, 'made', 201, { then: 'made' }],
    [REST, 'empty', 204, null],
    [INVOKE, 'made', 200, { then: 'made' }],
    [INVOKE, 'empty', 200, { then: 'empty' }],
  ])('%s confirms %s as %i', async (url, then, status, result) => {
    const asked = await owner.call('post', url).send({ then });
    expect([asked.status, ran]).toEqual([428, 0]);
    const done = await owner.confirm(asked.body.heldActionId);
    expect([done.status, done.body]).toEqual([200, { ok: true, status, result }]);
    expect(ran).toBe(1);
  });

  it.each([REST, INVOKE])('%s reports the refusal its handler gave', async (url) => {
    const asked = await owner.call('post', url).send({ then: 'busy' });
    const done = await owner.confirm(asked.body.heldActionId);
    expect([done.status, done.body.status, done.body.result.code]).toEqual([200, 404, 'not_found']);
    expect(ran).toBe(1);
  });
});
