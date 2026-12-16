/**
 * `tools.list` and `tools.call` over the wire (spec `space-computer-contract`
 * §5.3, W12): every new shape round-trips through JSON (O2), a field rides only
 * under the feature that brings it in, and no field of a list, a call or an
 * answer can carry a token, a bearer, a header or an address (Security S8).
 */
import { describe, expect, it } from 'vitest';
import { RelayCallResultBodySchemas, RelayCallSchema } from '../../session-relay-agent-computer.js';
import type { AgentComputerFeature } from '../features.js';
import { wireToolsFieldOutsideAgreed } from '../tools.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';

const CALL = {
  op: 'tools.call',
  agentId: AGENT,
  sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
  tool: 'mcp_add',
  input: { name: 'x' },
  runId: RUN,
  backgroundWorkId: 'task-1',
  marks: { outsider: true },
  turnFacts: { unattended: true, holdsConnection: false, mode: 'plan' },
} as const;

const LIST_ANSWER = {
  tools: [
    {
      name: 'mcp_add',
      description: 'Adds a server.',
      inputSchema: { type: 'object' },
      exposure: { alwaysLoad: true, annotations: { destructiveHint: false } },
    },
  ],
  toolsVersion: 'sha256:abc',
};

const IMAGE_ANSWER = {
  ok: true,
  output: 'A picture.',
  images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }],
};

describe('tools over the wire', () => {
  it('round-trips every new shape through JSON', () => {
    const list = {
      op: 'tools.list',
      agentId: AGENT,
      sessionId: '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b',
      runId: RUN,
    };
    for (const [schema, value] of [
      [RelayCallSchema, CALL],
      [RelayCallSchema, list],
      [RelayCallResultBodySchemas['tools.list'], LIST_ANSWER],
      [RelayCallResultBodySchemas['tools.call'], IMAGE_ANSWER],
    ] as const) {
      expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
    }
  });

  it('refuses a field whose feature was not agreed, and names that feature', () => {
    const base: AgentComputerFeature[] = ['tools.call', 'tools.list'];
    const run: AgentComputerFeature[] = [...base, 'tools.call.run'];
    const marks: AgentComputerFeature[] = [...run, 'tools.call.marks'];
    const all: AgentComputerFeature[] = [...marks, 'tools.call.facts'];
    expect(wireToolsFieldOutsideAgreed(CALL, base)).toBe('tools.call.run');
    expect(wireToolsFieldOutsideAgreed(CALL, run)).toBe('tools.call.marks');
    expect(wireToolsFieldOutsideAgreed(CALL, marks)).toBe('tools.call.facts');
    expect(wireToolsFieldOutsideAgreed(CALL, all)).toBeNull();
    // The base shape needs nothing beyond its own feature.
    const { runId: _r, backgroundWorkId: _b, marks: _m, turnFacts: _f, ...bare } = CALL;
    expect(wireToolsFieldOutsideAgreed(bare, base)).toBeNull();
  });

  it('has no field that could carry a token, a header or an address', () => {
    // The well-formed shapes read, so each refusal below is the extra field's.
    expect(RelayCallSchema.safeParse(CALL).success).toBe(true);
    expect(RelayCallResultBodySchemas['tools.list'].safeParse(LIST_ANSWER).success).toBe(true);
    // Strict all the way down: a field nobody declared is refused, at the top and inside.
    for (const extra of [
      { ...CALL, token: 'secret' },
      { ...CALL, headers: { authorization: 'Bearer x' } },
      { ...CALL, marks: { outsider: true, bearer: 'x' } },
      { ...CALL, turnFacts: { ...CALL.turnFacts, url: 'http://127.0.0.1:4242' } },
    ]) {
      expect(RelayCallSchema.safeParse(extra).success).toBe(false);
    }
    for (const extra of [
      { ...LIST_ANSWER, listenerUrl: 'http://127.0.0.1' },
      { tools: [{ ...LIST_ANSWER.tools[0], exposure: { token: 'x' } }] },
    ]) {
      expect(RelayCallResultBodySchemas['tools.list'].safeParse(extra).success).toBe(false);
    }
    expect(
      RelayCallResultBodySchemas['tools.call'].safeParse({ ...IMAGE_ANSWER, bearer: 'x' }).success
    ).toBe(false);
  });

  it('never lets a computer say a run is not marked, or name a teammate mark', () => {
    expect(RelayCallSchema.safeParse({ ...CALL, marks: { outsider: false } }).success).toBe(false);
    const teammate = { teammate: [{ roomId: 'room-1', authorId: 'member-1' }] };
    expect(RelayCallSchema.safeParse({ ...CALL, marks: teammate }).success).toBe(false);
  });

  it('keeps output and pictures together inside the one output bound', () => {
    const big = {
      ok: true,
      output: 'x'.repeat(400_000),
      images: [{ mimeType: 'image/png', data: 'A'.repeat(200_000) }],
    };
    expect(RelayCallResultBodySchemas['tools.call'].safeParse(big).success).toBe(false);
  });
});
