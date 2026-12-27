/**
 * The API document describes a body taken as one input field (`http.bodyField`) as what is sent:
 * the body itself, beside the path and the query, never an object that holds it.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { composeRegistry, defineCapability, registerCapabilitiesInOpenApi } from '../index.js';
import type { CapabilityDefinition } from '../capability-definition.js';

const Event = z.object({ id: z.string(), type: z.literal('ping') });

/** One made-up write at `/api/demo/docs/{id}/events`. */
function sends(
  input: z.ZodType,
  http: Partial<HttpSurface> = {},
  httpBody?: z.ZodType
): CapabilityDefinition {
  return defineCapability({
    id: 'demo.send',
    title: 'Send an event',
    description: 'Send a made-up event.',
    tier: 'act',
    area: null,
    areaNote: 'a made-up event',
    input,
    output: z.unknown(),
    surfaces: {
      http: { method: 'post', path: '/api/demo/docs/{id}/events', bodyField: 'event', ...http },
    },
    ...(httpBody ? { httpBody } : {}),
    invoke: async () => ({}),
  }) as CapabilityDefinition;
}
const compose = (capability: CapabilityDefinition) =>
  composeRegistry([{ name: 'demo', capabilities: [capability] }], { logger: noopLogger });

/** The operation the document describes for it. */
function described(capability: CapabilityDefinition) {
  const doc = new OpenAPIRegistry();
  registerCapabilitiesInOpenApi(compose(capability), doc);
  const spec = new OpenApiGeneratorV31(doc.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 't', version: '1' },
  });
  const { parameters, requestBody } = spec.paths!['/api/demo/docs/{id}/events']!.post!;
  const body = requestBody as {
    required?: boolean;
    content: Record<string, { schema: Record<string, unknown> }>;
  };
  return {
    from: (parameters as { name: string; in: string }[]).map((p) => `${p.in}:${p.name}`),
    required: body.required,
    schema: body.content['application/json']!.schema,
  };
}
const EVENT_SCHEMA = {
  type: 'object',
  properties: { id: { type: 'string' }, type: { type: 'string', enum: ['ping'] } },
  required: ['id', 'type'],
};

describe('a body taken as one field, in the API document', () => {
  it('is the field’s own schema, whose names never clash with the path’s', () => {
    const got = described(sends(z.object({ id: z.string(), event: Event })));
    expect(got).toEqual({ from: ['path:id'], required: true, schema: EVENT_SCHEMA });
  });

  it('is what the handler checks, where the field lets anything through', () => {
    const open = z.object({ id: z.string(), at: z.string().optional(), event: z.unknown() });
    const got = described(sends(open, { query: ['at'] }, Event));
    expect(got.from.sort()).toEqual(['path:id', 'query:at']);
    expect([got.required, got.schema]).toEqual([true, EVENT_SCHEMA]);
  });

  it('may be left out where the field may be', () => {
    const got = described(sends(z.object({ id: z.string(), event: Event.optional() })));
    expect([got.required, got.schema]).toEqual([false, EVENT_SCHEMA]);
  });

  it.each([
    ['a field the input lacks', sends(z.object({ id: z.string() })), /does not have/],
    [
      'a field nothing sends',
      sends(z.object({ id: z.string(), event: Event, at: z.string() })),
      /no request can send at/,
    ],
    [
      'a described body it does not take as a field',
      sends(z.object({ id: z.string() }), { bodyField: undefined }, Event),
      /takes it as a field/,
    ],
  ])('refuses to compose %s', (_what, capability, message) => {
    expect(() => compose(capability)).toThrow(message);
  });
});
