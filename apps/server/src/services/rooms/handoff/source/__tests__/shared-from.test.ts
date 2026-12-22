/**
 * A handed-off post's source is agent-only, and only the agent that posted it learns which of its
 * chats wrote it (DOR-4065).
 */
import { describe, expect, it } from 'vitest';
import type { RoomEntry, RoomSharedFrom } from '@dorkos/shared/room-schemas';
import type { RoomService } from '../../../room-service.js';
import { projectEntry } from '../../../service/room-entry-projection.js';
import { serverLabels } from '../../../../runtimes/shared/room-context-labels.js';
import { entryLabels } from '../shared-from.js';

const SPIN_OFF: RoomSharedFrom = {
  sessionId: 'chat-spin-1',
  kind: 'spin-off',
  runtime: 'claude-code',
  draftedAt: '2026-12-16T14:02:00.000Z',
  replies: true,
};

/** A post Bo's room chat made from a draft, as the store returns it. */
function handedOffPost(sharedFrom: RoomSharedFrom): RoomEntry {
  return {
    id: 'entry-1',
    seq: 7,
    roomId: 'room-1',
    authorId: 'author-bo',
    kind: 'post',
    createdAt: '2026-12-16T14:03:00.000Z',
    body: { text: 'Release notes are ready.', sharedFrom },
  } as RoomEntry;
}

/** Just enough of the rooms service for a projection: Bo, an agent at home in /agents/bo. */
const rooms = {
  authorRegistry: {
    getById: (id: string) =>
      id === 'author-bo' ? { id, kind: 'agent', naturalKey: '/agents/bo', handle: 'bo' } : null,
  },
  nameForAgents: () => 'Bo',
} as unknown as RoomService;

describe('a handed-off post read through the rooms tools', () => {
  it('names the chat, its link and how to pass a reply on to the agent that posted it', () => {
    const projected = projectEntry(rooms, handedOffPost(SPIN_OFF), '/agents/bo');
    expect(projected.text).toBe('Release notes are ready.');
    expect(projected.sharedFrom).toEqual({
      kind: 'spin-off',
      draftedAt: '2026-12-16T14:02:00.000Z',
      chatId: 'chat-spin-1',
      link: '/r/dork:chat:chat-spin-1',
      runtime: 'claude-code',
      findTitle: expect.stringContaining('chat_read shows it, by chat id, if you may read'),
      passReplyOn: expect.stringContaining('chat_send, to chat-spin-1'),
    });
  });

  it('tells any other agent only the kind of chat and when, never which chat', () => {
    for (const reader of ['/agents/kai', undefined]) {
      const projected = projectEntry(rooms, handedOffPost(SPIN_OFF), reader);
      expect(projected.sharedFrom).toEqual({
        kind: 'spin-off',
        draftedAt: '2026-12-16T14:02:00.000Z',
      });
      expect(JSON.stringify(projected)).not.toContain('chat-spin-1');
    }
  });
});

describe('a handed-off post in an agent turn context', () => {
  it('tells the posting agent a chat no message reaches, and others nothing named', () => {
    const task = {
      ...SPIN_OFF,
      sessionId: 'run-9',
      kind: 'scheduled-task',
      replies: false,
    } as const;
    const own = entryLabels(handedOffPost(task), 'author-bo').sharedFrom;
    expect(own).toContain('your scheduled task run (chat run-9 on claude-code)');
    expect(own).toContain('Its title is not kept here. The tool whose name ends in chat_read');
    expect(own).toContain('No chat message reaches that chat');
    const other = entryLabels(handedOffPost(task), 'author-kai').sharedFrom;
    expect(other).toBe(
      'shared from another of their chats (a scheduled task run), 2026-12-16T14:02:00.000Z'
    );
    expect(serverLabels({ sharedFrom: other }, (value) => value)).toBe(` [${other}]`);
  });
});
