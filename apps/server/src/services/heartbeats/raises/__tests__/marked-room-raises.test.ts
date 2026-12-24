/**
 * A marked beat's room raises are left out when the room has anyone outside the team in it, and
 * counted so the caller records each (spec `fewer-asks` §8.2.1); a team-only room, and any room
 * from a clean beat, take them as before.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { EndBeatInput } from '@dorkos/shared/heartbeat-schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  setMarkOutcomeSink,
  type MarkOutcomeRow,
} from '../../../core/turn-power/mark-record/mark-outcomes.js';
import { recordTurnLevels } from '../../../core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { recordMarkRefused, turnReadOutsideWords } from '../../../core/turn-power/outsider-turn.js';
import { holdMarkedRoomRaises, type MarkedRaisePort } from '../marked-room-raises.js';

const AGENT = '/agents/juno';
const INPUT: EndBeatInput = {
  summary: 'Checked.',
  raises: [
    { text: 'Words a stranger asked for.', rung: 'room', roomId: 'r-guest' },
    { text: 'Team news.', rung: 'room', roomId: 'r-team' },
    { text: 'For the report.', rung: 'report' },
  ],
};

/** Record a real turn for the beat chat, marked or not; only the model stream is replaced. */
async function beat(sessionId: string, marked: boolean): Promise<void> {
  const opts: MessageOpts = marked
    ? { carriedMarks: { outsider: true }, cwd: AGENT }
    : { cwd: AGENT };
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'default'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'beat', opts)) {
    /* drain */
  }
}

const PORT: MarkedRaisePort = {
  readOutsideWords: turnReadOutsideWords,
  refused: (turn) => recordMarkRefused(turn, 'heartbeat.end_beat', 'room-raise', 'refused'),
  teamOnly: (roomId) => roomId === 'r-team',
};

describe("a marked beat's room raises (fewer asks §8.2.1)", () => {
  let rows: MarkOutcomeRow[] = [];
  afterEach(() => setMarkOutcomeSink(undefined));
  const capture = () => {
    rows = [];
    setMarkOutcomeSink((row) => rows.push(row));
  };

  it('leaves out a raise for a room with outsiders, and records why', async () => {
    capture();
    await beat('beat-marked', true);
    const held = holdMarkedRoomRaises(INPUT, { sessionId: 'beat-marked', agentPath: AGENT }, PORT);
    expect(held.input.raises).toEqual([
      { text: 'Team news.', rung: 'room', roomId: 'r-team' },
      { text: 'For the report.', rung: 'report' },
    ]);
    expect(held.leftOut).toBe(1);
    // Recorded by `end_beat` once it is accepted, not here.
    expect(rows).toEqual([]);
  });

  it('holds every room raise when no room, or no mark, can be read', async () => {
    capture();
    await beat('beat-unjudged', true);
    const turn = { sessionId: 'beat-unjudged', agentPath: AGENT };
    const failing: MarkedRaisePort = {
      ...PORT,
      teamOnly: () => {
        throw new Error('the room store could not be read');
      },
    };
    for (const port of [undefined, failing]) {
      const held = holdMarkedRoomRaises(INPUT, turn, port);
      expect(held.input.raises).toEqual([{ text: 'For the report.', rung: 'report' }]);
      expect(held.leftOut).toBe(2);
    }
  });

  it('counts a beat with no chat to read the mark from as marked', () => {
    const held = holdMarkedRoomRaises(INPUT, { sessionId: '', agentPath: AGENT }, PORT);
    expect(held.input.raises).toEqual([
      { text: 'Team news.', rung: 'room', roomId: 'r-team' },
      { text: 'For the report.', rung: 'report' },
    ]);
    expect(held.leftOut).toBe(1);
  });

  it('leaves a clean beat’s raises as they were', async () => {
    capture();
    await beat('beat-clean', false);
    const held = holdMarkedRoomRaises(INPUT, { sessionId: 'beat-clean', agentPath: AGENT }, PORT);
    expect(held).toEqual({ input: INPUT, leftOut: 0, marked: false });
    expect(rows).toEqual([]);
  });
});
