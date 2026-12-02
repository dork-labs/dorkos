/**
 * When a Direct chat's notes count as seen, read from the run record (spec
 * `turns-survive-restarts` §3.4.1, T17a): once the turn that took them got its
 * message to the agent. A start a pause held, and a turn the agent opened by
 * itself, leave them for the next turn.
 *
 * @module server/services/rooms/direct-chat/__tests__/direct-chat-runs
 */
import { afterEach, expect, it } from 'vitest';
import { agentLookupFor, createRoomHarness, viewerOf } from '../../__tests__/room-test-harness.js';
import { setDirectNotesSource } from '../../../session/context-assembler.js';
import type { SpaceTurnPort, TurnRun } from '../../../runs/index.js';
import { wireDirectChats } from '../index.js';

const agents = agentLookupFor({ '/agents/ana': { name: 'ana', displayName: 'Ana' } });

afterEach(() => setDirectNotesSource(undefined));

it('moves the read cursor only when a caller’s run got its message to the agent', () => {
  const h = createRoomHarness({ agents });
  // The space face's `watch`, heard as the run record moves.
  const hearers: Array<(run: TurnRun) => void> = [];
  const turns = {
    watch: (hear: (run: TurnRun) => void) => {
      hearers.push(hear);
      return () => undefined;
    },
  } as Pick<SpaceTurnPort, 'watch'>;
  const chats = wireDirectChats({ store: h.store, authors: h.authors, rooms: h.service, turns });
  const chat = chats.ensureForAgent('/agents/ana', 'Ana');
  const moved = (run: Partial<TurnRun>): void => {
    const full = {
      sessionId: chat.sessionId,
      openedBy: 'caller',
      startedAt: null,
      deliveredAt: null,
      ...run,
    } as TurnRun;
    for (const hear of hearers) hear(full);
  };
  h.service.post(chat.roomId, viewerOf(h.service, chat.agentAuthorId), {
    authorId: chat.agentAuthorId,
    text: 'need your OK on #42',
  });

  expect(chats.takeUnseen(chat.sessionId)?.notes).toHaveLength(1);
  // A pause held this start: started, then back in line, nothing delivered.
  moved({ id: 'r1', status: 'started', startedAt: 'a' });
  moved({ id: 'r1', status: 'queued', startedAt: 'a' });
  // The agent woke by itself: no message, so no notes.
  moved({ id: 'wake', status: 'running', openedBy: 'runtime', startedAt: 'b', deliveredAt: 'b' });
  expect(chats.takeUnseen(chat.sessionId)?.notes).toHaveLength(1);

  // This time the message reached the agent, and the notes with it.
  moved({ id: 'r1', status: 'running', startedAt: 'c', deliveredAt: 'c' });
  expect(chats.takeUnseen(chat.sessionId)).toBeNull();

  // Notes taken for the next message while r1 still runs: a second reading of
  // r1 moves no cursor; the next run's delivery does.
  h.service.post(chat.roomId, viewerOf(h.service, chat.agentAuthorId), {
    authorId: chat.agentAuthorId,
    text: 'and the docs',
  });
  expect(chats.takeUnseen(chat.sessionId)?.notes).toHaveLength(1);
  moved({ id: 'r1', status: 'running', startedAt: 'c', deliveredAt: 'c' });
  expect(chats.takeUnseen(chat.sessionId)?.notes).toHaveLength(1);
  moved({ id: 'r2', status: 'running', startedAt: 'd', deliveredAt: 'd' });
  expect(chats.takeUnseen(chat.sessionId)).toBeNull();
});
