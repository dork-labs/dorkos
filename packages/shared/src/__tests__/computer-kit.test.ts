/**
 * The computer tools kit's payloads (spec `computer-side-starts-alone` D11):
 * each parses with its schema and round-trips through JSON unchanged, and the
 * rules a schema carries refuse what they should.
 */
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { KitCallContextSchema, KitCallerFactsSchema, KitOutcomeSchema } from '../computer-kit.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const RUN = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const PNG = 'iVBORw0KGgo=';

const samples: Array<[string, z.ZodType, unknown]> = [
  [
    'an agent caller',
    KitCallerFactsSchema,
    { agentPath: '/agents/quill', agentName: 'Quill', cwd: '/agents/quill' },
  ],
  ['a caller with no facts', KitCallerFactsSchema, {}],
  [
    'a call from a running turn',
    KitCallContextSchema,
    { agentId: AGENT, sessionId: 's-1', runId: RUN, callerFacts: { agentPath: '/agents/quill' } },
  ],
  ['a call from no agent and no chat', KitCallContextSchema, { callerFacts: {} }],
  ['a plain answer', KitOutcomeSchema, { ok: true, output: { status: 'scheduled' } }],
  [
    'an answer with a picture',
    KitOutcomeSchema,
    { ok: true, output: { w: 1 }, images: [{ mimeType: 'image/png', data: PNG }] },
  ],
  [
    'a tool error',
    KitOutcomeSchema,
    { ok: false, code: 'NOT_FOUND', message: '{"code":"NOT_FOUND","error":"No such file."}' },
  ],
];

describe('every kit payload parses and round-trips through JSON', () => {
  it.each(samples)('%s', (_name, schema, value) => {
    const parsed = schema.parse(value);
    expect(schema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(value);
  });
});

describe('the rules the kit schemas carry', () => {
  it('refuses a field the home does not vouch for', () => {
    expect(KitCallerFactsSchema.safeParse({ agentPath: '/a', token: 'x' }).success).toBe(false);
    expect(KitCallContextSchema.safeParse({ callerFacts: {}, identity: {} }).success).toBe(false);
  });

  it('refuses a context without caller facts, or with a malformed run', () => {
    expect(KitCallContextSchema.safeParse({ sessionId: 's-1' }).success).toBe(false);
    expect(KitCallContextSchema.safeParse({ callerFacts: {}, runId: 'run-1' }).success).toBe(false);
  });
});
