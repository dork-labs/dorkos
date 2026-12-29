/**
 * Security Must 2 for re-seating (spec: `.temp` brief "Re-seat P0"): a room
 * seat moved onto a fresh session keeps every mark the old session carried,
 * BEFORE the new one runs a turn. Marks are keyed by session id, so a fresh id
 * would otherwise start unmarked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { sessionMetadata } from '@dorkos/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { markedBoundOf } from '../chat-row/chat-key-limit.js';
import { marksOf, passedOnLevelOf, postLevelFor, recordTurnLevels } from '../turn-levels.js';
import { noteBridgedSender, setContinuationHoldDb } from '../continuation-hold.js';
import { carrySessionMarks, movedChatStartsHeld } from '../seat-marks.js';

const DEFAULT = { asks: 'always', reach: 'edit' } as const;
const TEAMMATE = [{ roomId: 'space-room', authorId: 'priya' }] as const;

/** A runtime that answers every send with one `done`, wrapped the way the registry wraps it. */
function wrapped(): AgentRuntime {
  const runtime = {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime;
  return recordTurnLevels(runtime, () => 'bypassPermissions');
}

async function send(runtime: AgentRuntime, sessionId: string, opts?: MessageOpts) {
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

describe('carrySessionMarks', () => {
  it('carries the outsider and teammate marks of a capped turn to the new seat', async () => {
    const runtime = wrapped();
    await send(runtime, 'old-a', {
      permissionCeiling: { ...DEFAULT, outsider: true, teammate: TEAMMATE },
    });

    carrySessionMarks('old-a', 'new-a');

    const marks = marksOf('new-a', undefined);
    expect(marks.outsider).toBe(true);
    expect(marks.teammate).toEqual(TEAMMATE);
    // What the new seat's post hands on is still capped, and only the teammate's chain rides on.
    expect(passedOnLevelOf('new-a')?.teammate).toEqual(TEAMMATE);
    expect(passedOnLevelOf('new-a')?.outsider).toBeUndefined();
    expect(postLevelFor(['new-a'])?.asks).toBe('always');
    expect(markedBoundOf('new-a', undefined)).toBeDefined();
  });

  it('adds nothing to the new seat when the old one carried no mark', async () => {
    const runtime = wrapped();
    await send(runtime, 'old-c');

    carrySessionMarks('old-c', 'new-c');

    expect(marksOf('new-c', undefined)).toEqual({});
  });

  it('never takes a mark away from the new seat', async () => {
    const runtime = wrapped();
    await send(runtime, 'new-d', { permissionCeiling: { ...DEFAULT, outsider: true } });
    await send(runtime, 'old-d');

    carrySessionMarks('old-d', 'new-d');

    expect(marksOf('new-d', undefined).outsider).toBe(true);
  });

  it('keeps the old seat marked after the move', async () => {
    const runtime = wrapped();
    await send(runtime, 'old-e', { permissionCeiling: { ...DEFAULT, outsider: true } });

    carrySessionMarks('old-e', 'new-e');

    expect(marksOf('old-e', undefined).outsider).toBe(true);
  });
});

describe('movedChatStartsHeld', () => {
  afterEach(() => setContinuationHoldDb(undefined));

  it('holds a linked chat a stranger spoke in, and no other chat its latest turn left free', () => {
    // Purpose: a stranger's words on a bridge move with the chat; a free chat stays free.
    const db = createTestDb();
    setContinuationHoldDb(db);
    const createdAt = '2026-12-27T12:00:00.000Z';
    for (const [sessionId, launchOrigin] of [
      ['linked', 'relay-binding'],
      ['clean-linked', 'relay-binding'],
      ['app', 'interactive'],
    ] as const) {
      db.insert(sessionMetadata).values({ sessionId, createdAt, launchOrigin }).run();
    }
    noteBridgedSender('linked', { marked: true, bridged: true });
    expect(['linked', 'clean-linked', 'app'].map(movedChatStartsHeld)).toEqual([
      true,
      false,
      false,
    ]);
  });
});
