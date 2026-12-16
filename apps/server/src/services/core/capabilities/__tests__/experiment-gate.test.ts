/**
 * `http.experiment` at registry build and in the OpenAPI document (DOR-4978,
 * "mount gap 5"): only an experiment on the Settings list may gate a path, only
 * over HTTP, and the document says what the 404 means. The doors' answers are
 * pinned on a real capability in `routes/__tests__/docs-links.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { noopLogger } from '@dorkos/shared/logger';
import { HTTP_EXPERIMENTS, type CapabilitySurfaces } from '@dorkos/shared/capabilities';

import { composeRegistry, defineCapability } from '../index.js';
import { registerCapabilitiesInOpenApi } from '../openapi-projection.js';
import { EXPERIMENTS } from '../../config/experiments-registry.js';

/** A read behind `experiment`, with the given extra surfaces. */
function gated(experiment: string, extra: Partial<CapabilitySurfaces> = {}) {
  const http = { method: 'get', path: '/api/sample', experiment } as CapabilitySurfaces['http'];
  return defineCapability({
    id: 'sample.read',
    title: 'Read a sample',
    description: 'Reads a sample.',
    tier: 'observe',
    area: null,
    areaNote: 'a test read',
    input: z.object({}),
    output: z.object({ ok: z.boolean() }),
    surfaces: { http, ...extra },
    invoke: async () => ({ ok: true }),
  });
}

/** Compose one domain holding `capability`. */
function compose(capability: ReturnType<typeof gated>) {
  return composeRegistry([{ name: 'sample', capabilities: [capability] }], { logger: noopLogger });
}

describe('http.experiment', () => {
  it('lists only switches on the Settings experiments list', () => {
    const paths = EXPERIMENTS.map((entry) => entry.path);
    expect(paths).toEqual(expect.arrayContaining([...HTTP_EXPERIMENTS]));
  });

  it('composes behind an experiment on the Settings list', () => {
    expect(compose(gated('docs.enabled')).get('sample.read')).toBeDefined();
  });

  it('refuses at registry build a flag off the closed list, which only a cast can declare', () => {
    expect(() => compose(gated('docs.enabeld'))).toThrow(
      '"sample.read" is behind "docs.enabeld", which is not an experiment.'
    );
  });

  it('refuses an MCP surface, which the doors’ check never reaches', () => {
    const withTool = gated('docs.enabled', {
      mcp: { toolName: 'sample_read', servers: ['external'] },
    });
    expect(() => compose(withTool)).toThrow('so it has no MCP surface');
  });

  it('documents the 404 the doors answer while the experiment is off', () => {
    const doc = new OpenAPIRegistry();
    registerCapabilitiesInOpenApi(compose(gated('docs.enabled')), doc);
    const route = doc.definitions.find(
      (def) => def.type === 'route' && def.route.path === '/api/sample'
    );
    const responses = route?.type === 'route' ? route.route.responses : {};
    expect(responses[404]).toMatchObject({
      description: '`not_found`: the `docs.enabled` experiment is off',
    });
  });
});
