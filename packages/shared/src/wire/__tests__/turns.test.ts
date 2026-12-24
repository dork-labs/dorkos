/**
 * `turn.start` under `turn.start.run` (spec `space-computer-contract` §5.2,
 * W15): the whole start request round-trips through the frame the computer
 * decodes (O2), and a start that passes its byte budget is refused naming the
 * cap, before it is sent (O19).
 */
import { describe, expect, it } from 'vitest';
import { AGENT_COMPUTER_MAX_BODY_BYTES } from '../../session-relay-agent-computer.js';
import { FULL_REQUEST, ROOM_TURN } from '../../__tests__/turn-port-samples.fixture.js';
import { HomeToAgentComputerFrameSchema } from '../reads.js';
import {
  TURN_PROMPT_BLOCK_CAPS,
  TURN_START_FIELD_CAPS,
  TURN_START_MAX_BYTES,
  TurnStartRunSchema,
  encodeTurnStartFrame,
  parseTurnStartAnswer,
  turnStartBudgetBreach,
  turnStartBudgetReason,
  type TurnStartRun,
} from '../turns.js';

const ID = '01KJXYKJYW4N8QGQ5W4GB6YT01';
const FACTS = { tasksEnabled: true, relayEnabled: false, memoryBenched: false };
const BLOCKS = { unmarkedTurnClause: 'carries no outsider mark' };
const START = { op: 'turn.start', run: FULL_REQUEST, promptFacts: FACTS, blocks: BLOCKS } as const;

/** The start with some of its request's fields replaced. */
const startWith = (run: Record<string, unknown>) => ({
  ...START,
  run: { ...FULL_REQUEST, ...run },
});

describe('turn.start', () => {
  it('carries the whole start request and the prompt facts, as the computer decodes them', () => {
    const text = encodeTurnStartFrame(ID, TurnStartRunSchema.parse(START));
    expect(text).not.toBeNull();
    const frame = HomeToAgentComputerFrameSchema.parse(JSON.parse(text!));
    expect(frame).toEqual({ type: 'request', id: ID, request: START });
  });

  it('is refused without an agent, or with a field the contract does not name', () => {
    const { agentId: _agentId, ...noAgent } = FULL_REQUEST;
    expect(TurnStartRunSchema.safeParse({ ...START, run: noAgent }).success).toBe(false);
    expect(TurnStartRunSchema.safeParse({ ...START, rules: 'inline' }).success).toBe(false);
  });

  it('answers with the turn port’s own answer, never the old turn id', () => {
    expect(parseTurnStartAnswer({ refused: 'rules_missing' })).toEqual({
      refused: 'rules_missing',
    });
    expect(parseTurnStartAnswer({ sessionId: FULL_REQUEST.sessionId, turnId: ID })).toBeNull();
  });
});

describe('the byte budget (O19)', () => {
  it('adds up to 740,224 bytes, leaving room in one frame', () => {
    expect(TURN_START_MAX_BYTES).toBe(740_224);
    expect(AGENT_COMPUTER_MAX_BODY_BYTES - TURN_START_MAX_BYTES).toBeGreaterThan(40_000);
  });

  it('refuses words under the character cap that pass the byte cap, naming it', () => {
    // 190,000 characters of three bytes each: within 200,000 characters, over 560,000 bytes.
    const content = '界'.repeat(190_000);
    expect(turnStartBudgetBreach({ ...FULL_REQUEST, content }, FACTS)).toEqual({
      part: 'content',
      cap: TURN_START_FIELD_CAPS.content,
      bytes: 570_002,
    });
    const start = startWith({ content }) as TurnStartRun;
    expect(TurnStartRunSchema.safeParse(start).success).toBe(false);
    expect(encodeTurnStartFrame(ID, start)).toBeNull();
  });

  it('measures a room’s context with the carries, and counts the granted folders', () => {
    const room = { ...ROOM_TURN, context: JSON.stringify({ text: 'x'.repeat(33_000) }) };
    expect(turnStartBudgetBreach({ ...FULL_REQUEST, room }, FACTS)?.part).toBe('carries');
    const folders = Array.from({ length: 33 }, (_, i) => ({ path: `/tmp/f${i}`, access: 'read' }));
    expect(
      turnStartBudgetBreach({ ...FULL_REQUEST, additionalDirectories: folders }, FACTS)
    ).toEqual({ part: 'directoryCount', cap: 32, bytes: 33 });
    expect(turnStartBudgetBreach(FULL_REQUEST, FACTS)).toBeNull();
  });

  it('refuses a prompt block over its own cap, naming the block and the cap, never cutting it', () => {
    const blockCaps = Object.values(TURN_PROMPT_BLOCK_CAPS).reduce((sum, cap) => sum + cap, 0);
    // Every block at its cap, with the switches and the keys, still fits the prompt facts.
    const empty = { memory: '', taskAppend: '', docEvents: '', unmarkedTurnClause: '' };
    const keys = JSON.stringify({
      promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
      blocks: empty,
    }).length;
    expect(blockCaps + keys - 2 * 4).toBeLessThanOrEqual(TURN_START_FIELD_CAPS.promptFacts);
    const cap = TURN_PROMPT_BLOCK_CAPS.taskAppend;
    const taskAppend = 'x'.repeat(cap);
    const breach = turnStartBudgetBreach(FULL_REQUEST, FACTS, { ...BLOCKS, taskAppend });
    expect(breach).toEqual({ part: { block: 'taskAppend' }, cap, bytes: cap + 2 });
    expect(turnStartBudgetReason(breach!)).toBe(
      `The taskAppend prompt block is ${cap + 2} bytes, over its cap of ${cap}.`
    );
    const start = { ...START, blocks: { ...BLOCKS, taskAppend } };
    expect(TurnStartRunSchema.safeParse(start).success).toBe(false);
    expect(encodeTurnStartFrame(ID, start as TurnStartRun)).toBeNull();
    // Just under its cap, the same block goes whole.
    const fits = { ...BLOCKS, taskAppend: taskAppend.slice(2) };
    expect(TurnStartRunSchema.parse({ ...START, blocks: fits }).blocks.taskAppend).toBe(
      fits.taskAppend
    );
  });
});
