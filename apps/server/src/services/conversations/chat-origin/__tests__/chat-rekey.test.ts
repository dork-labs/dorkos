/**
 * A re-key's destination must be free or the computer's own alias (spec
 * `computer-side-starts-alone` §5.5; Security's C13 read, M3, S2 and S3): the
 * space decides from its own data for both ids, a plain re-key on this Mac
 * moves as it always has, and a required re-key moves with the computer's own
 * transaction or not at all, heard only once it commits.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  eq,
  roomSeatLaunchRequirements,
  sessionBirthAllocations,
  sessionMetadata,
  sessionStartedBy,
  type Db,
} from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { RequiredSessionIdentityError } from '../../../../lib/replay/required-session-identity-error.js';
import { rekeyRequiredSessionIdentity } from '../../../session/recovery/rekey-metadata.js';
import { setRecordPorts } from '../../../runs/records/index.js';
import { setTurnFactsSink } from '../../../session/turn-port/facts.js';
import { setChatRekeySettled } from '../../../session/origin/rekey-moves.js';
import { chatRekeyDeps } from '../../../../startup/space-views.js';
import {
  ChatRekeyRefusedError,
  chatRekeySettle,
  createChatRekey,
  onChatRekeyed,
  type ChatPlacement,
  type ChatRekeyRecord,
} from '../chat-rekey.js';
import {
  cancelChatStart,
  insertChatStart,
  setChatStarterRows,
} from '../../../session/origin/chat-start-birth.js';
import {
  SessionStartedByStore,
  setChatBirths,
  startedByStarterRows,
} from '../session-started-by-store.js';
import { SessionTouchStore } from '../session-touch-store.js';
import { wireChatRekeyForTest } from './chat-rekey.fixture.js';

const AT = 1_764_547_200_000;

let db: Db;
let startedBy: SessionStartedByStore;
let heard: Array<[string, string]>;
let stopListening: () => void;
let unwire: () => void;

beforeEach(() => {
  db = createTestDb();
  startedBy = new SessionStartedByStore(db);
  heard = [];
  stopListening = onChatRekeyed((from, to) => heard.push([from, to]));
  unwire = wireChatRekeyForTest(db);
});

afterEach(() => {
  stopListening();
  unwire();
});

const rekey = (from: string, to: string, required = false): ChatRekeyRecord => ({
  kind: 'chat_rekeyed',
  actor: { kind: 'runtime', runtime: 'claude-code' },
  at: AT,
  fromChatId: from,
  toChatId: to,
  required,
});

/** A chat another chat started. */
function started(sessionId: string, by = 'parent'): void {
  startedBy.insert({
    sessionId,
    kind: 'chat',
    startedBySessionId: by,
    reason: null,
    extensionId: null,
    originExtensionId: null,
    createdAt: '2026-12-11T00:00:00.000Z',
  });
}

/** A recovery launch `id` whose own destination is `destination`, held by each of `held`. */
function requiredLaunch(id: string, destination: string, held: string[] = [destination]): void {
  db.insert(roomSeatLaunchRequirements)
    .values({
      id,
      destinationSessionId: destination,
      sourceSessionId: `failed-${id}`,
      sourceDispatchId: `dispatch-${id}`,
      startSeq: 1,
      endSeq: 4,
      payload: JSON.stringify({
        version: 1,
        roomId: 'room',
        authorId: 'author',
        runtime: 'claude-code',
        root: '/accounts/exact',
        accountId: 'registered',
        inference: 'own-account',
        billing: 'subscription',
      }),
      state: 'settled',
      createdAt: '2026-12-11T00:00:00.000Z',
    })
    .run();
  for (const sessionId of held) {
    db.insert(sessionMetadata)
      .values({
        sessionId,
        runtime: 'claude-code',
        requiredLaunchId: id,
        createdAt: '2026-12-11T00:00:00.000Z',
      })
      .run();
  }
}

/** The writer startup wires, with the computers' chats placed as `places` says, when given. */
const writer = (places?: Record<string, ChatPlacement>) =>
  createChatRekey(db, {
    ...chatRekeyDeps(),
    ...(places ? { placements: { of: (chatId) => places[chatId] ?? 'none' } } : {}),
  });

const starterOf = (sessionId: string) =>
  db.select().from(sessionStartedBy).where(eq(sessionStartedBy.sessionId, sessionId)).get();

describe('a plain re-key on this Mac', () => {
  it('moves who started it, whom it started and its touches, then is heard', () => {
    started('old');
    started('child', 'old');
    new SessionTouchStore(db).recordOpened('old', '2026-12-11T01:00:00.000Z');
    writer()(rekey('old', 'new'), { local: true });
    expect(starterOf('new')?.startedBySessionId).toBe('parent');
    expect(starterOf('child')?.startedBySessionId).toBe('new');
    expect(new SessionTouchStore(db).resolve(['new']).get('new')?.openedAt).toBeTruthy();
    expect(heard).toEqual([['old', 'new']]);
  });

  it('moves all three or none: a failed move leaves every row and tells nobody', () => {
    started('old');
    new SessionTouchStore(db).recordOpened('old', '2026-12-11T01:00:00.000Z');
    const write = createChatRekey(db, {
      ...chatRekeyDeps(),
      moveScheduledChats: () => {
        throw new Error('the beat rows could not move');
      },
    });
    expect(() => write(rekey('old', 'new'), { local: true })).toThrow(/beat rows/);
    expect(starterOf('old')).toBeDefined();
    expect(new SessionTouchStore(db).resolve(['old']).has('old')).toBe(true);
    expect(heard).toEqual([]);
  });

  it('is refused when the space holds only the new id to a required launch', () => {
    requiredLaunch('held', 'new');
    expect(() => writer()(rekey('old', 'new'), { local: true })).toThrow(ChatRekeyRefusedError);
  });

  it('is refused when the space holds the chat to a required launch', () => {
    requiredLaunch('held', 'old');
    started('old');
    expect(() => writer()(rekey('old', 'new'), { local: true })).toThrow(ChatRekeyRefusedError);
    expect(starterOf('old')).toBeDefined();
    expect(heard).toEqual([]);
  });
});

describe('a re-key from another computer (M3)', () => {
  it('is refused while the space cannot place a computer’s chats', () => {
    expect(() => writer()(rekey('old', 'new'), { local: false })).toThrow(/cannot place/);
  });

  it('is refused when the old id is placed on another computer', () => {
    const write = writer({ old: 'other' });
    expect(() => write(rekey('old', 'new'), { local: false })).toThrow(/old id is not placed/);
  });

  it('is refused when the new id is placed on another computer', () => {
    const write = writer({ old: 'reporter', new: 'other' });
    expect(() => write(rekey('old', 'new'), { local: false })).toThrow(/neither unplaced/);
  });

  it('is refused when the new id holds a space row, though it says it is not required', () => {
    started('old');
    started('child', 'new');
    const write = writer({ old: 'reporter' });
    expect(() => write(rekey('old', 'new'), { local: false })).toThrow(/independently occupied/);
    expect(starterOf('child')?.startedBySessionId).toBe('new');
    expect(starterOf('old')).toBeDefined();
  });

  it('passes for the computer’s own alias, whose rows it may carry', () => {
    requiredLaunch('alias', 'new', ['old', 'new']);
    started('old');
    started('new', 'elsewhere');
    const write = writer({ old: 'reporter', new: 'reporter' });
    write(rekey('old', 'new', true), { local: false });
    expect(starterOf('new')?.startedBySessionId).toBe('elsewhere');
    expect(heard).toEqual([['old', 'new']]);
  });
});

describe('a required re-key (S2, S3)', () => {
  /** A recovery chat `old`, as the seat mover leaves it. */
  function recovery(): void {
    requiredLaunch('req', 'old');
    started('old');
  }

  it('refused by an occupied started-by row, rolls everything back and is never heard', () => {
    recovery();
    started('taken');
    expect(() => rekeyRequiredSessionIdentity(db, 'old', 'taken')).toThrow(
      RequiredSessionIdentityError
    );
    expect(starterOf('old')?.startedBySessionId).toBe('parent');
    expect(
      db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, 'old')).get()
        ?.requiredLaunchId
    ).toBe('req');
    expect(heard).toEqual([]);
  });

  it('rolled back after the space accepted it, is never heard', () => {
    recovery();
    // The computer's own check, after the space's moves: an outstanding birth on the new id.
    db.insert(sessionBirthAllocations)
      .values({
        sessionId: 'new',
        version: 1,
        sourceKind: 'internal',
        createdAt: '2026-12-11T00:00:00.000Z',
        internalSource: { kind: 'server-mint', owner: 'chat-start', mintedSessionId: 'new' },
      })
      .run();
    expect(() => rekeyRequiredSessionIdentity(db, 'old', 'new')).toThrow(
      RequiredSessionIdentityError
    );
    expect(starterOf('old')?.startedBySessionId).toBe('parent');
    expect(starterOf('new')).toBeUndefined();
    expect(heard).toEqual([]);
    // Nothing is left held to be heard with the next re-key.
    writer()(rekey('a', 'b'), { local: true });
    expect(heard).toEqual([['a', 'b']]);
  });

  it('committed, moves the space rows and is heard once', () => {
    recovery();
    expect(rekeyRequiredSessionIdentity(db, 'old', 'new')).toBe(true);
    expect(starterOf('new')?.startedBySessionId).toBe('parent');
    expect(heard).toEqual([['old', 'new']]);
  });

  it('throws when no writer takes the record, and moves nothing', () => {
    recovery();
    setRecordPorts({ chatRekeyed: undefined });
    expect(() => rekeyRequiredSessionIdentity(db, 'old', 'new')).toThrow(
      RequiredSessionIdentityError
    );
    expect(starterOf('old')).toBeDefined();
  });

  it('throws when no sink takes records', () => {
    recovery();
    setTurnFactsSink(undefined);
    expect(() => rekeyRequiredSessionIdentity(db, 'old', 'new')).toThrow(
      RequiredSessionIdentityError
    );
    expect(starterOf('old')).toBeDefined();
  });
});

describe('a new chat’s birth before the Mac’s boot wires it (S1)', () => {
  const start = () =>
    startedBy.insertChatStart({
      sessionId: 'born',
      kind: 'chat',
      startedBySessionId: 'parent',
      reason: null,
      extensionId: null,
      originExtensionId: null,
      createdAt: '2026-12-11T00:00:00.000Z',
    });

  afterEach(() => {
    setChatBirths(undefined);
    setChatStarterRows(undefined);
  });

  it('refuses with no births handed in', () => {
    expect(start).toThrow(/No chat births are registered/);
    expect(starterOf('born')).toBeUndefined();
  });

  it('refuses with no starter rows, and writes no row any other way', () => {
    setChatBirths({ insert: insertChatStart, cancel: cancelChatStart });
    expect(start).toThrow(/No starter rows are registered/);
    expect(starterOf('born')).toBeUndefined();
  });

  it('writes the starter row through the registered rows', () => {
    setChatBirths({ insert: insertChatStart, cancel: cancelChatStart });
    setChatStarterRows(startedByStarterRows);
    start();
    expect(starterOf('born')?.startedBySessionId).toBe('parent');
  });
});

describe('only the Mac’s boot registers a chat’s birth (S1)', () => {
  it('no file outside tests names the birth or starter-row registration but boot and its owners', () => {
    const src = path.resolve(fileURLToPath(import.meta.url), '../../../../..');
    const naming = fs
      .readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.[cm]?[jt]sx?$/u.test(file) && !/(^|\/)__tests__\//u.test(file))
      .filter((file) =>
        /\b(setChatBirths|setChatStarterRows|startedByStarterRows)\b/u.test(
          fs.readFileSync(path.join(src, file), 'utf8')
        )
      )
      .sort();
    expect(naming).toEqual([
      'services/conversations/chat-origin/session-started-by-store.ts',
      'services/session/origin/chat-start-birth.ts',
      'startup/steps/session-services.ts',
    ]);
  });
});

describe('a re-key inside a transaction settles with that transaction alone (Security S-2, C13-3)', () => {
  it('holds a required re-key until its own connection’s transaction commits', () => {
    requiredLaunch('launch-s2', 'canon-s2', ['request-s2', 'canon-s2']);
    db.transaction(() => writer()(rekey('request-s2', 'canon-s2', true), { local: true }));
    expect(heard).toEqual([]);
    chatRekeySettle.committed(createTestDb().$client);
    expect(heard).toEqual([]);
    chatRekeySettle.committed(db.$client);
    expect(heard).toEqual([['request-s2', 'canon-s2']]);
  });

  it('refuses a plain re-key inside another transaction, and a required one with no settle', () => {
    expect(() =>
      db.transaction(() => writer()(rekey('plain-a', 'plain-b'), { local: true }))
    ).toThrow(/cannot join/);
    setChatRekeySettled(undefined);
    expect(() =>
      db.transaction(() => writer()(rekey('req-a', 'req-b', true), { local: true }))
    ).toThrow(/No settle/);
    expect(heard).toEqual([]);
  });
});

describe('what the space holds decides, whatever the record says (Security S-3)', () => {
  it('refuses a required re-key when the space holds neither id', () => {
    expect(() => writer()(rekey('free-a', 'free-b', true), { local: true })).toThrow(
      ChatRekeyRefusedError
    );
  });

  it('refuses another computer’s plain re-key when the space holds the old id', () => {
    requiredLaunch('launch-s3', 'held-s3');
    expect(() =>
      writer({ 'held-s3': 'reporter' })(rekey('held-s3', 'next-s3'), { local: false })
    ).toThrow(/required launch/);
  });
});
