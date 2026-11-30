import { describe, expect, it } from 'vitest';
import openapiTS, { astToString, type OpenAPI3 } from 'openapi-typescript';
import { withOptionalRequestDefaults } from '../../scripts/request-defaults.js';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: { $ref: string }) => ({ content: { 'application/json': { schema } } });

/** One request-only body, one answer-only shape, and one both reach. */
const document: OpenAPI3 = {
  openapi: '3.1.0',
  info: { title: 't', version: '1' },
  paths: {
    '/api/things': {
      post: {
        operationId: 'things.create',
        requestBody: json(ref('CreateThing')),
        responses: { 200: { description: 'ok', ...json(ref('Thing')) } },
      },
    },
  },
  components: {
    schemas: {
      CreateThing: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string' },
          enabled: { type: 'boolean', default: true, description: 'On or off.' },
          shared: ref('Shared'),
          default: { type: 'string' },
        },
      },
      Thing: {
        type: 'object',
        properties: { enabled: { type: 'boolean', default: true }, shared: ref('Shared') },
      },
      Shared: { type: 'object', properties: { mode: { type: 'string', default: 'a' } } },
    },
  },
};

const typesOf = async (doc: OpenAPI3) => astToString(await openapiTS(doc, { silent: true }));
/** One component's generated type, from its name to its closing brace. */
const block = (types: string, name: string) =>
  types.match(new RegExp(`\\n\\s+${name}: \\{[\\s\\S]*?\\n {8}\\};`))?.[0] ?? '';

describe('withOptionalRequestDefaults', () => {
  it('lets a request-only body leave out what it defaults, and keeps answers whole', async () => {
    // The generator alone makes the defaulted field required in the request.
    expect(block(await typesOf(document), 'CreateThing')).toContain('enabled: boolean;');

    const types = await typesOf(withOptionalRequestDefaults(document));
    const create = block(types, 'CreateThing');
    expect(create).toContain('enabled?: boolean;');
    expect(create).toContain('On or off. Defaults to `true`.');
    // A property named `default` is a field, not a keyword.
    expect(create).toContain('default?: string;');
    // An answer, and a shape an answer also reaches, keep their defaults present.
    expect(block(types, 'Thing')).toContain('enabled: boolean;');
    expect(block(types, 'Shared')).toContain('mode: string;');
  });

  it('does not change the document it is given', () => {
    const copy = structuredClone(document);
    withOptionalRequestDefaults(document);
    expect(document).toEqual(copy);
  });
});
