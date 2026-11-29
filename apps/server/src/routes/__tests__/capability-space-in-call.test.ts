/**
 * The space in a call over HTTP (spec `member-checks` §5.2, M8, V5): on a
 * capability's own REST path and on the invoke route, the handler sees the space
 * the server built, whatever the request names in a header or a field of its
 * input. Driven behind the real chain and a real owner sign-in, through one
 * made-up capability.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { z } from 'zod';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { defineCapability } from '../../services/core/capabilities/capability-definition.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

/** What the handler saw, in order. */
const seen: Array<SpaceInCall | undefined> = [];

const OTHER = 'dork:space:01JAAAAAAAAAAAAAAAAAAAAAAA';

const probe = defineCapability({
  id: 'testspace.where',
  title: 'Made-up read',
  description: 'A made-up read that records the space it was called in.',
  tier: 'observe',
  area: null,
  areaNote: 'a made-up read',
  input: z.object({ space: z.string().optional() }),
  output: z.object({ ok: z.literal(true) }),
  surfaces: { http: { method: 'post', path: '/api/testspace/where' } },
  invoke: async (_deps, _input, context) => {
    seen.push(context.space);
    return { ok: true as const };
  },
});

const owner = frontDoorStepUpHarness(() => {
  const domain = { name: 'testspace', capabilities: [probe] };
  const registry = composeRegistry([domain], { logger: noopLogger });
  return [
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: domain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ];
});

beforeEach(() => {
  seen.length = 0;
});

describe('the space a capability sees over HTTP', () => {
  it.each([
    ['its own REST path', '/api/testspace/where'],
    ['the invoke route', '/api/capabilities/testspace.where/invoke'],
  ])(
    'V5: on %s, is the server-built space, never the one the request names',
    async (_door, url) => {
      // Purpose: fails if a header or an input field could choose the space a call acts in.
      const res = await owner.call('post', url).set('x-dork-space', OTHER).send({ space: OTHER });
      expect(res.status).toBe(200);
      expect(seen).toEqual([{ private: true }]);
    }
  );
});
