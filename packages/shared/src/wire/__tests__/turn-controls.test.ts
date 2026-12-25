/**
 * The per-run stop, the answer and the chats' end over the wire (spec
 * `space-computer-contract` §5.2, §6.2, step W16): each round-trips through
 * the frame the computer decodes (O2), an answer carries a one-time yes or no
 * and nothing standing, and an answer from the computer is read only in its
 * own shape.
 */
import { describe, expect, it } from 'vitest';
import { HomeToAgentComputerFrameSchema } from '../reads.js';
import {
  encodeTurnControlFrame,
  parseTurnControlAnswer,
  type SessionsEndRequest,
  type TurnAnswerRequest,
  type TurnControlRequest,
  type TurnStopRequest,
} from '../turns.js';

const ID = 'c01KJXYKJYW4N8QGQ5W4GB6YT01';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YT02';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const DIGEST = 'a'.repeat(64);

const STOP: TurnStopRequest = { op: 'turn.stop', runId: RUN };
const TASK_STOP: TurnStopRequest = { op: 'turn.stop', runId: RUN, backgroundWorkId: 'task-1' };
const ANSWER: TurnAnswerRequest = {
  op: 'turn.answer',
  runId: RUN,
  askId: 'toolu_1',
  inputDigest: DIGEST,
  response: { kind: 'tool', approved: false, denyReason: 'Not this folder.' },
};
const END: SessionsEndRequest = { op: 'sessions.end', sessionIds: [CHAT] };

describe('turn.stop, turn.answer and sessions.end', () => {
  it.each([STOP, TASK_STOP, ANSWER, END] as TurnControlRequest[])(
    'round-trip through the frame the computer decodes: $op',
    (request) => {
      const text = encodeTurnControlFrame(ID, request);
      expect(text).not.toBeNull();
      const frame = HomeToAgentComputerFrameSchema.parse(JSON.parse(text!));
      expect(frame).toEqual({ type: 'request', id: ID, request });
      expect(JSON.parse(JSON.stringify(frame))).toEqual(frame);
    }
  );

  it('carries no standing yes and no name: an answer is one time only', () => {
    const always = { ...ANSWER, response: { kind: 'tool', approved: true, alwaysAllow: true } };
    const named = { ...ANSWER, response: { kind: 'tool', approved: true, answeredBy: 'Sam' } };
    expect(encodeTurnControlFrame(ID, always as TurnControlRequest)).toBeNull();
    expect(encodeTurnControlFrame(ID, named as TurnControlRequest)).toBeNull();
    expect(encodeTurnControlFrame(ID, { ...ANSWER, inputDigest: 'short' })).toBeNull();
  });

  it('refuses a stop or an end that names nothing well formed', () => {
    expect(encodeTurnControlFrame(ID, { ...STOP, runId: 'not a run' })).toBeNull();
    expect(encodeTurnControlFrame(ID, { ...END, sessionIds: [] })).toBeNull();
  });

  it('reads each answer only in its own shape', () => {
    const receipt = { outcome: 'closed', runtime: 'claude-code' };
    expect(parseTurnControlAnswer(STOP)(receipt)).toEqual(receipt);
    expect(parseTurnControlAnswer(STOP)({ ...receipt, by: 'someone' })).toBeNull();
    expect(parseTurnControlAnswer(ANSWER)({ ok: true })).toEqual({ ok: true });
    expect(parseTurnControlAnswer(ANSWER)({ ok: 'yes' })).toBeNull();
    expect(parseTurnControlAnswer(END)({ ended: [CHAT] })).toEqual({ ended: [CHAT] });
  });

  it('refuses an end answer that names a chat it was not asked about', () => {
    const other = '1b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
    expect(parseTurnControlAnswer(END)({ ended: [CHAT, other] })).toBeNull();
  });
});
