/** Room stranger classification and carried marks without a database-backed harness. */
import { describe, expect, it } from 'vitest';
import type { AgentRuntime, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { RoomEntry } from '@dorkos/shared/room-schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import type { AuthorRecord, AuthorRegistry } from '../author-registry.js';
import {
  answersOutsideWords,
  answersSomeoneElse,
  strangerMarkForEntries,
} from '../limits/turn-ceiling.js';
import { turnBoundsOf } from '../limits/teammate-turn.js';
import { marksForShown } from '../limits/context-entries.js';
import type { RoomContextData } from '@dorkos/shared/additional-context';
import {
  lastTurnLevelOf,
  noteEntryMarks,
  recordTurnLevels,
  setEntryMarksStore,
} from '../../core/turn-power/turn-levels.js';
import { carryRoomPostWords } from '../../core/turn-power/outside-words.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';

const record = (
  id: string,
  kind: AuthorRecord['kind'],
  naturalKey: string,
  linkedOwnerKey: string | null = null
): AuthorRecord => ({
  id,
  kind,
  naturalKey,
  displayName: id,
  handle: null,
  emoji: null,
  color: null,
  imageUrl: null,
  mintedForManifestId: null,
  linkedOwnerKey,
});

const owner = record('owner', 'human', 'user:owner-account');
const teammate = record('teammate', 'human', 'user:teammate-account');
const agent = record('agent', 'agent', '/agents/bolt');
const bridgedPhone = record(
  'phone',
  'human',
  'platform:telegram:bot-example:phone-7',
  'user:owner-account'
);
const slackPerson = record('slack-person', 'human', 'platform:slack:bot-example:person-7');
const theirAgent = record('their-agent', 'agent', 'platform:community:space-example:agent-7');
const records = new Map(
  [owner, teammate, agent, bridgedPhone, slackPerson, theirAgent].map((one) => [one.id, one])
);
const authors = {
  getMany: (ids: readonly string[]) =>
    new Map(ids.flatMap((id) => (records.has(id) ? [[id, records.get(id)!]] : []))),
} as unknown as AuthorRegistry;
const isOwner = (authorId: string) => authorId === owner.id;

/** Record the Full level produced by one room turn option set. */
function levelFor(carriedOutsider?: true): TurnPermissionLevel {
  const sessionId = `room-classification-${carriedOutsider ? 'marked' : 'owner'}`;
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  runtime.sendMessage(
    sessionId,
    'made-up room message',
    turnBoundsOf({
      additionalDirectories: [],
      ...(carriedOutsider ? { carriedOutsider } : {}),
    })
  );
  return lastTurnLevelOf(sessionId)!;
}

describe('room stranger classification (DOR-3858)', () => {
  it('marks only non-owner people when enabled, including a linked bridged phone', () => {
    expect(strangerMarkForEntries(true, authors, [{ authorId: owner.id }], isOwner)).toEqual({});
    expect(strangerMarkForEntries(true, authors, [{ authorId: agent.id }], isOwner)).toEqual({});
    expect(strangerMarkForEntries(true, authors, [{ authorId: teammate.id }], isOwner)).toEqual({
      carriedOutsider: true,
    });
    expect(strangerMarkForEntries(true, authors, [{ authorId: bridgedPhone.id }], isOwner)).toEqual(
      {
        carriedOutsider: true,
      }
    );
  });

  it('adds no mark when disabled and never lowers Full', () => {
    expect(strangerMarkForEntries(false, authors, [{ authorId: teammate.id }], isOwner)).toEqual(
      {}
    );
    expect(levelFor()).toEqual({ asks: 'never', reach: 'everything' });
    expect(levelFor(true)).toEqual({ asks: 'never', reach: 'everything', outsider: true });
  });
});

describe('a mini app post in a room marks the turn that reads it (DOR-4587)', () => {
  const room = 'room-classification-mini-app';

  it('marks a turn reading a post kept with the outsider mark, flag on or off', () => {
    noteEntryMarks('entry-mini-app-reply', { outsider: true }, room);
    const read = [{ id: 'entry-mini-app-reply', authorId: agent.id }];
    for (const enabled of [true, false]) {
      expect(
        strangerMarkForEntries(enabled, authors, read, isOwner, room),
        String(enabled)
      ).toEqual({ carriedOutsider: true });
    }
  });

  it('marks a turn reading a forward a mini app made', () => {
    const via = {} as NonNullable<RoomEntry['body']['via']>;
    const read = [{ id: 'entry-forward', authorId: owner.id, body: { via } }];
    expect(strangerMarkForEntries(false, authors, read, isOwner, room)).toEqual({
      carriedOutsider: true,
    });
  });

  it("leaves the owner's and an agent's own posts unmarked", () => {
    const read = [
      { id: 'entry-owner-post', authorId: owner.id },
      { id: 'entry-agent-post', authorId: agent.id },
    ];
    expect(strangerMarkForEntries(true, authors, read, isOwner, room)).toEqual({});
  });
});

describe('an agent post that relays outside words marks the turn that reads it (DOR-4587)', () => {
  const room = 'room-classification-relay';

  it('marks a turn reading an agent post kept with the outsider mark', () => {
    noteEntryMarks('entry-agent-relay', { outsider: true }, room);
    const read = [{ id: 'entry-agent-relay', authorId: agent.id }];
    expect(strangerMarkForEntries(true, authors, read, isOwner, room)).toEqual({
      carriedOutsider: true,
    });
  });

  it('carries a second-hand relay as the outside-words note, never the mark', () => {
    carryRoomPostWords('entry-agent-hop', ['chat-that-read-a-stranger'], () => true);
    const read = [{ id: 'entry-agent-hop', authorId: agent.id }];
    // The gates read the note (`turnReadOutsideWords`); a spreading mark would hold local work.
    expect(answersOutsideWords(authors, read, room)).toBe(true);
    expect(strangerMarkForEntries(true, authors, read, isOwner, room)).toEqual({});
  });
});

describe('a mini app post only in the ambient window the turn is shown (DOR-4587)', () => {
  const room = 'room-classification-shown';
  const shownPost = { id: 'entry-shown-mini-app', authorId: owner.id } as RoomEntry;
  const deps = {
    store: { listEntriesByIds: () => [shownPost] },
    reactions: { listFor: () => new Map() },
    authors,
    isOwnerAuthor: isOwner,
  };
  // `pending` is the unread ambient window `room-context.ts` renders, from `ambientFrom` to the trigger.
  const context = { pending: [{ id: shownPost.id }], ownRecent: [] } as unknown as RoomContextData;

  it('marks the turn with stranger marking off', () => {
    noteEntryMarks(shownPost.id, { outsider: true }, room);
    const answered = [{ id: 'entry-owner-ask', authorId: owner.id }];
    expect(marksForShown(false, deps, room, answered, context, agent.id)).toEqual({
      carriedOutsider: true,
      outsideWords: true,
    });
  });
});

describe('a relayed post after a restart (DOR-4587)', () => {
  const room = 'room-classification-restart';

  it('marks the turn from the mark kept on the post’s row, with nothing in memory', () => {
    // A restart empties the in-memory record; only the `turn_marks` column is left.
    setEntryMarksStore({
      write: () => {},
      read: (roomId, entryId) =>
        roomId === room && entryId === 'entry-relay-before-restart' ? { outsider: true } : null,
    });
    try {
      const read = [{ id: 'entry-relay-before-restart', authorId: agent.id }];
      expect(strangerMarkForEntries(true, authors, read, isOwner, room)).toEqual({
        carriedOutsider: true,
      });
      const clean = [{ id: 'entry-plain-agent-post', authorId: agent.id }];
      expect(strangerMarkForEntries(true, authors, clean, isOwner, room)).toEqual({});
    } finally {
      setEntryMarksStore(null);
    }
  });
});

describe('whether someone else wrote what a turn answers', () => {
  const room = 'room-classification-someone-else';
  const via = {} as NonNullable<RoomEntry['body']['via']>;
  const post = (id: string, by: AuthorRecord | string) => ({
    id: `entry-someone-else-${id}`,
    authorId: typeof by === 'string' ? by : by.id,
  });
  const askedBy = (entries: ReturnType<typeof post>[], inSpaceRoom = false) =>
    answersSomeoneElse(authors, entries, isOwner, inSpaceRoom, room);

  it.each([
    ['the owner', post('owner', owner), false],
    ['our own agent', post('agent', agent), false],
    ['a person on Telegram', post('telegram', bridgedPhone), true],
    ['a person on Slack', post('slack', slackPerson), true],
    ['a teammate', post('teammate', teammate), true],
    ['a teammate’s agent', post('their-agent', theirAgent), true],
    ['an author nobody can look up', post('nobody', 'author-gone'), true],
    ['a mini app’s forward', { ...post('forward', owner), body: { via } }, true],
  ])('reads a post by %s', (_who, entry, expected) => {
    expect(askedBy([entry])).toBe(expected);
  });

  it('tells a mini app’s post from our agent’s post that carries the same mark', () => {
    const fromApp = post('app', owner);
    const passedOn = post('passed-on', agent);
    for (const { id } of [fromApp, passedOn]) noteEntryMarks(id, { outsider: true }, room);
    expect(askedBy([fromApp])).toBe(true);
    expect(askedBy([passedOn])).toBe(false);
  });

  it('counts an agent’s post in a shared space when nothing was kept about it', () => {
    expect(askedBy([post('space-agent', agent)], true)).toBe(true);
  });

  it('counts one post among several the turn answers', () => {
    expect(askedBy([post('first', owner), post('second', bridgedPhone)])).toBe(true);
  });
});
