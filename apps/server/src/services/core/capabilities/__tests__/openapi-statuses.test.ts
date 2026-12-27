/**
 * The API document names every status a capability declares: a second success its handler may pick
 * (`http.successes`), and a `429` of its own or from its rate limit.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { composeRegistry, defineCapability, registerCapabilitiesInOpenApi } from '../index.js';
import { ownRefusals, type CapabilityDefinition } from '../capability-definition.js';

const refusals = ownRefusals({
  TERMINAL_LIMIT: {
    status: 429,
    code: 'terminal_limit',
    detail: 'Too many made-up terminals are open.',
    when: 'as many as one server may hold are open',
  },
});
const RATE = {
  windowMs: 60_000,
  limit: 5,
  headers: 'standard',
  detail: 'Too many tests. Wait a minute, then try again.',
} as const;

/** The responses the document gives one made-up write. */
function responses(
  http: Partial<HttpSurface>,
  httpErrors: CapabilityDefinition['httpErrors'] = {}
) {
  const capability = defineCapability({
    id: 'demo.open',
    title: 'Open a thing',
    description: 'Open a made-up thing.',
    tier: 'act',
    area: null,
    areaNote: 'a made-up thing',
    input: z.object({}),
    output: z.object({ id: z.string() }),
    httpErrors,
    surfaces: { http: { method: 'post', path: '/api/demo/things', ...http } },
    invoke: async () => ({ id: 'a' }),
  }) as CapabilityDefinition;
  const doc = new OpenAPIRegistry();
  registerCapabilitiesInOpenApi(
    composeRegistry([{ name: 'demo', capabilities: [capability] }], { logger: noopLogger }),
    doc
  );
  const spec = new OpenApiGeneratorV31(doc.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 't', version: '1' },
  });
  return spec.paths!['/api/demo/things']!.post!.responses as Record<
    string,
    { description: string; content?: Record<string, { schema: { properties?: object } }> }
  >;
}
/** Whether a status carries the action's own result. */
const carriesResult = (answer: { content?: Record<string, { schema: { properties?: object } }> }) =>
  'id' in (answer.content?.['application/json']?.schema.properties ?? {});

describe('the statuses a capability declares, in the API document', () => {
  it('names each success its handler may pick, and a 204 with no body', () => {
    const got = responses({ success: 201, successes: [200, 202, 204] });
    expect([200, 201, 202].map((status) => carriesResult(got[status]!))).toEqual([
      true,
      true,
      true,
    ]);
    expect(got[204]).toEqual({ description: 'Open a thing result' });
  });

  it('keeps the one success, and the approval’s 202, where none is declared', () => {
    const got = responses({ success: 201 });
    expect(got[200]).toBeUndefined();
    expect(got[204]).toBeUndefined();
    expect(got[429]).toBeUndefined();
    expect(carriesResult(got[202]!)).toBe(false);
  });

  it('names a declared 429 with its sentence, over the rate limit’s own', () => {
    const own = responses({}, refusals.httpErrors);
    expect(own[429]!.description).toContain('Too many made-up terminals are open.');
    expect(Object.keys(own[429]!.content!)).toEqual(['application/problem+json']);
    expect(responses({ rateLimit: RATE })[429]!.description).toContain(RATE.detail);
    const both = responses({ rateLimit: RATE }, refusals.httpErrors);
    expect(both[429]!.description).toBe(own[429]!.description);
  });
});
