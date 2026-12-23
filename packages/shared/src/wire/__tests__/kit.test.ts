/**
 * The `kit.call` request (spec `space-computer-contract` §5.4, W13): it
 * round-trips through JSON (O2), rides the frames a home sends an agent
 * computer, and is keyed by a ULID `callId`, never a connection's request id.
 */
import { describe, expect, it } from 'vitest';
import {
  KitCallAnswerSchema,
  KitCallRequestFrameSchema,
  KitCallRequestSchema,
  KitWireCallerFactsSchema,
} from '../kit.js';
import { HomeToAgentComputerFrameSchema } from '../reads.js';

const CALL = {
  op: 'kit.call',
  callId: '01KJXYKJYW4N8QGQ5W4GB6YC01',
  agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
  sessionId: '5f0c1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
  runId: '01KJXYKJYW4N8QGQ5W4GB6YR01',
  tool: 'diff_view',
  input: { path: 'src/index.ts' },
  callerFacts: { agentLive: true },
};

describe('KitCallRequestSchema', () => {
  it('round-trips a call and its framed form through JSON', () => {
    expect(KitCallRequestSchema.parse(JSON.parse(JSON.stringify(CALL)))).toEqual(CALL);
    const frame = { type: 'request', id: 'r1', request: CALL };
    expect(HomeToAgentComputerFrameSchema.parse(JSON.parse(JSON.stringify(frame)))).toEqual(frame);
    expect(KitCallRequestFrameSchema.parse(frame)).toEqual(frame);
  });

  it('refuses a call keyed by a request id, or carrying a field it does not name', () => {
    expect(KitCallRequestSchema.safeParse({ ...CALL, callId: 'r1' }).success).toBe(false);
    expect(KitCallRequestSchema.safeParse({ ...CALL, bearer: 'x' }).success).toBe(false);
  });

  it('carries no home path: a frame naming the agent folder or the chat folder is refused (S8)', () => {
    expect(Object.keys(KitWireCallerFactsSchema.shape)).toEqual(['agentLive']);
    const keys = Object.keys(KitCallRequestSchema.shape);
    expect(keys).toContain('callerFacts');
    expect(keys.filter((key) => /path|cwd|folder|home/i.test(key))).toEqual([]);
    for (const facts of [
      { agentLive: true, agentPath: '/Users/made-up/agents/atlas' },
      { agentLive: true, cwd: '/Users/made-up/projects/atlas' },
      { agentLive: true, agentName: 'Atlas' },
    ]) {
      const frame = { type: 'request', id: 'r1', request: { ...CALL, callerFacts: facts } };
      expect(KitCallRequestFrameSchema.safeParse(frame).success).toBe(false);
      expect(HomeToAgentComputerFrameSchema.safeParse(frame).success).toBe(false);
    }
    expect(KitCallRequestSchema.safeParse({ ...CALL, agentPath: '/a' }).success).toBe(false);
  });

  it('answers with the tools.call outcome, images included', () => {
    const answer = {
      ok: true,
      output: 'Captured.',
      images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    };
    expect(KitCallAnswerSchema.parse(JSON.parse(JSON.stringify(answer)))).toEqual(answer);
  });
});
