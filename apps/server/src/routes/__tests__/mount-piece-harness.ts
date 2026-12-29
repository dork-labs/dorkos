/**
 * Made-up capabilities served on both HTTP doors behind the real `/api` chain, for the tests of
 * one mount piece at a time: the capability's own path, and `POST /api/capabilities/{id}/invoke`.
 *
 * @module routes/__tests__/mount-piece-harness
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { z } from 'zod';
import type { MiddlewareHandler } from 'hono';
import request, { type Test } from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import type { ApiEnv } from '../../http/api-chain.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import {
  composeRegistry,
  defineCapability,
  type CapabilityDefinition,
  type CapabilityHandlerContext,
  type CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import type { CapabilityDoorPorts } from '../capability-dispatch.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';

/** What a made-up capability does. */
export type ProbeHandler = (input: unknown, context: CapabilityHandlerContext) => unknown;

/**
 * One made-up capability.
 *
 * @param id - Its id, in the `probe` domain.
 * @param http - Its HTTP surface.
 * @param run - Its handler.
 * @param input - Its input schema; anything goes by default.
 */
export function probe(
  id: `${string}.${string}`,
  http: HttpSurface,
  run: ProbeHandler = () => ({ ok: true }),
  input: z.ZodType = z.unknown()
): CapabilityDefinition {
  return defineCapability({
    id,
    title: 'Made-up action',
    description: 'A made-up action for a mount test.',
    tier: http.method === 'get' ? 'observe' : 'act',
    area: null,
    areaNote: 'a test probe',
    input,
    output: z.unknown(),
    surfaces: { http },
    invoke: async (_deps, value, context) => run(value, context),
  }) as CapabilityDefinition;
}

/** A served set of probes. */
export interface ServedProbes {
  /** The registry behind both doors, for an in-process call. */
  registry: CapabilityRegistry;
  /** One request on a path. */
  call(method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string): Test;
  /** One call through `/invoke`. */
  invoke(id: string, input?: object): Test;
}

/** Marks a request as one the network listener admitted. */
export const FROM_NETWORK: MiddlewareHandler<ApiEnv> = async (c, next) => {
  markIngress(c.env.incoming, 'lan');
  await next();
};

/** One server per test file, with login off and no owner; returns the way to serve probes on it. */
export function mountPieceHarness(): (
  capabilities: readonly CapabilityDefinition[],
  options?: { ports?: CapabilityDoorPorts; before?: MiddlewareHandler<ApiEnv> }
) => ServedProbes {
  const target = swappableServer();
  let home: string;
  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'dorkos-mount-piece-'));
    initConfigManager(home);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  return (capabilities, { ports, before } = {}) => {
    const registry = composeRegistry([{ name: 'probe', capabilities: [...capabilities] }], {
      logger: noopLogger,
    });
    const server = target.mount(
      honoGroupListener(
        [
          {
            path: '/',
            routes: createCapabilityHttpRoutes({
              registry: () => registry,
              capabilities,
              ...(ports ? { ports } : {}),
            }),
          },
          { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry, ports) },
        ],
        before ? { before } : {}
      )
    );
    return {
      registry,
      call: (method, url) => request(server)[method](url),
      invoke: (id, input = {}) =>
        request(server).post(`/api/capabilities/${id}/invoke`).send(input),
    };
  };
}
