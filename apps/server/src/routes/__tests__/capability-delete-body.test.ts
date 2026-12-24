/**
 * A `delete` that declares `http.deleteBody` reads its input from a JSON body, as a write does,
 * on its REST path and in its OpenAPI document; any other `delete` ignores a body (DOR-4978).
 *
 * @vitest-environment node
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { noopLogger } from '@dorkos/shared/logger';
import type { HttpSurface } from '@dorkos/shared/capabilities';

import {
  composeRegistry,
  defineCapability,
  registerCapabilitiesInOpenApi,
  type CapabilityDefinition,
} from '../../services/core/capabilities/index.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';

// The routes are served through the `/api` chain, whose session gate reads a real config.
let base = '';
beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'delete-body-route-')));
  initConfigManager(path.join(base, 'home'));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const target = swappableServer();

/** A delete capability that echoes the input it was handed. */
function remover(http: HttpSurface): CapabilityDefinition {
  return defineCapability({
    id: 'demo.remove',
    title: 'Remove demo things',
    description: 'Removes demo things.',
    tier: 'act',
    area: null,
    input: z.object({ groupId: z.string(), source: z.string().optional() }),
    output: z.unknown(),
    surfaces: { http },
    invoke: async (_deps, input) => ({ got: input }),
  }) as CapabilityDefinition;
}

/** Serve one capability on the mount, behind the chain's body parser. */
function serve(capability: CapabilityDefinition) {
  const registry = composeRegistry([{ name: 'demo', capabilities: [capability] }], {
    logger: noopLogger,
  });
  return target.mount(
    honoGroupListener({
      path: '/',
      routes: createCapabilityHttpRoutes({ registry: () => registry, capabilities: [capability] }),
    })
  );
}

describe('a delete that reads a JSON body', () => {
  it('reads its input from the body, and the path still wins', async () => {
    const listener = serve(
      remover({ method: 'delete', path: '/api/demo/{groupId}', deleteBody: true })
    );
    const res = await request(listener)
      .delete('/api/demo/g1?source=from-query')
      .send({ source: 'from-body', groupId: 'not-the-path' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ got: { groupId: 'g1', source: 'from-body' } });
  });

  it('refuses a body that fails the schema with the mount’s 400', async () => {
    const listener = serve(
      remover({ method: 'delete', path: '/api/demo/{groupId}', deleteBody: true })
    );
    const res = await request(listener).delete('/api/demo/g1').send({ source: 7 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
  });

  it('ignores a body on a delete that does not declare one, and reads the query', async () => {
    const listener = serve(remover({ method: 'delete', path: '/api/demo/{groupId}' }));
    const res = await request(listener)
      .delete('/api/demo/g1?source=from-query')
      .send({ source: 'from-body' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ got: { groupId: 'g1', source: 'from-query' } });
  });

  it('documents the body only for the delete that reads one', () => {
    const document = (deleteBody: boolean) => {
      const capability = remover({
        method: 'delete',
        path: '/api/demo/{groupId}',
        ...(deleteBody ? { deleteBody: true as const } : {}),
      });
      const doc = new OpenAPIRegistry();
      registerCapabilitiesInOpenApi(
        composeRegistry([{ name: 'demo', capabilities: [capability] }], { logger: noopLogger }),
        doc
      );
      return new OpenApiGeneratorV31(doc.definitions).generateDocument({
        openapi: '3.1.0',
        info: { title: 'test', version: '0' },
      }).paths?.['/api/demo/{groupId}']?.delete;
    };
    expect(document(true)?.requestBody).toBeDefined();
    expect(JSON.stringify(document(true)?.parameters)).not.toContain('"query"');
    expect(document(false)?.requestBody).toBeUndefined();
  });
});
