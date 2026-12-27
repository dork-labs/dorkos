/**
 * The level a turn runs at is recorded as it is sent and kept with each room post its author
 * writes. A turn answering a post runs at its own agent's level, whoever wrote it (DOR-3440): only
 * a network sign-in's hold on the post itself, or a teammate's chain, bounds it.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  entryLevelOf,
  lastTurnLevelOf,
  aliasTurnLevel,
  markRunningTurn,
  markRunningTurnOutsider,
  noteEntryHeldToDefault,
  noteEntryLevel,
  postLevelFor,
  passedOnLevelOf,
  recordTurnLevels,
  TURN_LEVEL_MEMORY,
} from '../turn-levels.js';
import { linkSessionId } from '../../../session/resolution/session-key-registry.js';
import { ceilingForEntries, ceilingForEntry } from '../../../rooms/limits/turn-ceiling.js';
import { ceilingForContinuation } from '../carry-on-ceiling.js';
import { lastTurnHeld, noteTurnHold, setContinuationHoldDb } from '../continuation-hold.js';
import type { AuthorRegistry } from '../../../rooms/author-registry.js';

const DEFAULT = { asks: 'always', reach: 'edit' };
const ACCEPT_EDITS = { asks: 'when-risky', reach: 'edit' };
const FULL = { asks: 'never', reach: 'everything' };
/** Default, recorded from a turn a hold bound. */
const DEFAULT_OUTSIDER = { ...DEFAULT, outsider: true };

/** A runtime that answers every send with one `done`, wrapped the way the registry wraps it. */
function wrapped(stored: Record<string, string | null>): AgentRuntime {
  const runtime = {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      yield { type: 'done', data: {} } as StreamEvent;
    },
  } as unknown as AgentRuntime;
  return recordTurnLevels(runtime, (id) => stored[id] ?? null);
}

async function send(runtime: AgentRuntime, sessionId: string, opts?: MessageOpts) {
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}

/** An author registry holding exactly the given authors. */
function authors(
  records: Record<string, { kind: 'human' | 'agent' | 'system'; naturalKey: string }>
): AuthorRegistry {
  return {
    getMany: (ids: readonly string[]) =>
      new Map(ids.filter((id) => records[id]).map((id) => [id, records[id]!])),
  } as unknown as AuthorRegistry;
}

const REGISTRY = authors({
  ana: { kind: 'agent', naturalKey: '/agents/ana' },
  dalton: { kind: 'human', naturalKey: 'operator' },
  stranger: { kind: 'human', naturalKey: 'platform:telegram:4242' },
});

/** A fresh id per call: the record is process-wide, so tests never share keys. */
let counter = 0;
const fresh = (name: string) => `${name}-${(counter += 1)}`;

describe('the level a turn runs at', () => {
  it('is the stored mode when the turn carries no ceiling', async () => {
    const s1 = fresh('s');
    await send(wrapped({ [s1]: 'bypassPermissions' }), s1);
    expect(lastTurnLevelOf(s1)).toEqual(FULL);
  });

  it('is held to the turn’s ceiling, whatever is stored', async () => {
    const s1 = fresh('s');
    await send(wrapped({ [s1]: 'bypassPermissions' }), s1, {
      permissionCeiling: 'runtime-default',
    });
    expect(lastTurnLevelOf(s1)).toEqual(DEFAULT_OUTSIDER);
  });

  it('is held to every bound of a list ceiling at once', async () => {
    const s1 = fresh('s');
    await send(wrapped({ [s1]: 'bypassPermissions' }), s1, {
      permissionCeiling: [FULL as never, 'runtime-default'],
    });
    expect(lastTurnLevelOf(s1)).toEqual(DEFAULT_OUTSIDER);
  });

  it('reads an unconfirmed Auto as Default, and nothing stored as the runtime default', async () => {
    const auto = fresh('auto');
    const none = fresh('none');
    const runtime = wrapped({ [auto]: 'auto' });
    await send(runtime, auto);
    await send(runtime, none);
    expect(lastTurnLevelOf(auto)).toEqual(DEFAULT);
    expect(lastTurnLevelOf(none)).toEqual(DEFAULT);
  });

  it('takes the stricter of the stored mode and a per-send one', async () => {
    const s1 = fresh('s');
    await send(wrapped({ [s1]: 'bypassPermissions' }), s1, { permissionMode: 'acceptEdits' });
    expect(lastTurnLevelOf(s1)).toEqual(ACCEPT_EDITS);
  });

  it('follows a session the runtime renamed mid-turn', async () => {
    const placeholder = fresh('placeholder');
    const canonical = fresh('canonical');
    await send(wrapped({ [placeholder]: 'acceptEdits' }), placeholder);
    aliasTurnLevel(placeholder, canonical);
    expect(lastTurnLevelOf(canonical)).toEqual(ACCEPT_EDITS);
  });

  it('remembers a bounded number of conversations, oldest forgotten first', async () => {
    const runtime = wrapped({});
    const prefix = fresh('bound');
    for (let i = 0; i <= TURN_LEVEL_MEMORY; i += 1) await send(runtime, `${prefix}-${i}`);
    expect(lastTurnLevelOf(`${prefix}-0`)).toBeUndefined();
    expect(lastTurnLevelOf(`${prefix}-${TURN_LEVEL_MEMORY}`)).toEqual(DEFAULT);
  });
});

describe('a chat still sent under its first id, reported renamed on every turn (Security B3)', () => {
  const MARKED: MessageOpts = { permissionCeiling: 'runtime-default' };
  /** The chat's first and second id, after a marked first turn that was renamed. */
  async function markedThenRenamed() {
    const [sent, canonical] = [fresh('sent'), fresh('canonical')];
    const runtime = wrapped({ [sent]: 'bypassPermissions', [canonical]: 'bypassPermissions' });
    await send(runtime, sent, MARKED);
    aliasTurnLevel(sent, canonical);
    expect(lastTurnLevelOf(canonical)).toEqual(DEFAULT_OUTSIDER);
    return { sent, canonical, runtime };
  }

  it('gives the new id a clean later turn’s level', async () => {
    const { sent, canonical, runtime } = await markedThenRenamed();
    await send(runtime, sent);
    aliasTurnLevel(sent, canonical);
    expect(lastTurnLevelOf(canonical)).toEqual(FULL);
  });

  it('never clears a newer turn’s mark with a late report of an older one', async () => {
    const [sent, canonical] = [fresh('sent'), fresh('canonical')];
    const runtime = wrapped({ [sent]: 'bypassPermissions', [canonical]: 'bypassPermissions' });
    await send(runtime, sent);
    aliasTurnLevel(sent, canonical);
    linkSessionId(sent, canonical);
    await send(runtime, canonical, MARKED);
    aliasTurnLevel(sent, canonical);
    expect(lastTurnLevelOf(canonical)).toEqual(DEFAULT_OUTSIDER);
  });

  it('never clears a mark that landed on the new id after the later turn started', async () => {
    const { sent, canonical, runtime } = await markedThenRenamed();
    await send(runtime, sent);
    // Both kinds land on the id in hand; nothing told the old id.
    markRunningTurnOutsider(canonical);
    markRunningTurn(canonical, { teammate: [{ roomId: 'r', authorId: 'a' }] });
    aliasTurnLevel(sent, canonical);
    aliasTurnLevel(sent, canonical);
    expect(lastTurnLevelOf(canonical)).toMatchObject({
      outsider: true,
      teammate: [{ roomId: 'r', authorId: 'a' }],
    });
  });

  it('never clears another chat’s mark, or one a carry left on the new id', async () => {
    const { canonical, runtime } = await markedThenRenamed();
    const other = fresh('other');
    await send(runtime, other);
    aliasTurnLevel(other, canonical);
    expect(lastTurnLevelOf(canonical)?.outsider).toBe(true);
    // The merge is of two chats now: no later turn of either replaces it by a rename.
    await send(runtime, other);
    aliasTurnLevel(other, canonical);
    expect(lastTurnLevelOf(canonical)?.outsider).toBe(true);
  });

  it('drops the level a held turn handed on once a later turn with no hold is reported', async () => {
    const { sent, canonical, runtime } = await markedThenRenamed();
    // The held turn hands on the chat's own power, never the stranger's hold.
    expect(passedOnLevelOf(canonical)).toEqual(FULL);
    await send(runtime, sent, { permissionMode: 'acceptEdits' });
    aliasTurnLevel(sent, canonical);
    expect(passedOnLevelOf(canonical)).toEqual(ACCEPT_EDITS);
  });

  it('merges a late report’s hand-off with the new id’s own level', async () => {
    const [sent, canonical] = [fresh('sent'), fresh('canonical')];
    const runtime = wrapped({ [sent]: 'bypassPermissions', [canonical]: 'acceptEdits' });
    await send(runtime, sent, MARKED);
    await send(runtime, canonical);
    aliasTurnLevel(sent, canonical);
    expect(passedOnLevelOf(canonical)).toEqual(ACCEPT_EDITS);
    // And the other way round: only the new id's turn was held.
    const [low, held] = [fresh('sent'), fresh('canonical')];
    const other = wrapped({ [low]: 'acceptEdits', [held]: 'bypassPermissions' });
    await send(other, low);
    await send(other, held, MARKED);
    aliasTurnLevel(low, held);
    expect(passedOnLevelOf(held)).toEqual(ACCEPT_EDITS);
  });
});

describe('the level a post is kept with', () => {
  it('keeps the level of the turn that wrote it, not of a later one', async () => {
    const ana = fresh('ana');
    const entry = fresh('entry');
    const runtime = wrapped({ [ana]: 'bypassPermissions' });
    await send(runtime, ana, { permissionCeiling: 'runtime-default' });
    noteEntryLevel(entry, postLevelFor([ana]));
    // A person then talks to the same conversation at its own level.
    await send(runtime, ana);
    // Ana's own level: a hold and its mark stay on the turn they bound (DOR-3440).
    expect(entryLevelOf(entry)).toEqual(FULL);
  });

  it('is the stricter of the calling session and the author’s turn in the room', async () => {
    // Ana has an Accept edits turn in R2 and a held Full turn in R1; posting from R1's turn into
    // R2 keeps R2's lower level, and R1's hold goes no further.
    const inR1 = fresh('ana-r1');
    const inR2 = fresh('ana-r2');
    const runtime = wrapped({ [inR1]: 'bypassPermissions', [inR2]: 'acceptEdits' });
    await send(runtime, inR1, { permissionCeiling: 'runtime-default' });
    await send(runtime, inR2);
    expect(postLevelFor([inR1, inR2])).toEqual(ACCEPT_EDITS);
  });

  it('vouches for nothing when a session is unknown or none is named', async () => {
    const known = fresh('known');
    await send(wrapped({ [known]: 'bypassPermissions' }), known);
    expect(postLevelFor([])).toBeUndefined();
    expect(postLevelFor([undefined, null])).toBeUndefined();
    expect(postLevelFor([known, fresh('never-ran')])).toBeUndefined();
    const entry = fresh('entry');
    noteEntryLevel(entry, undefined);
    expect(entryLevelOf(entry)).toBeUndefined();
  });
});

describe('the ceiling a room entry puts on the turn it starts (DOR-3440)', () => {
  it('bounds nothing, whoever wrote it', async () => {
    const session = fresh('ana');
    const entry = fresh('e-ana');
    await send(wrapped({ [session]: 'acceptEdits' }), session);
    noteEntryLevel(entry, postLevelFor([session]));
    for (const posted of [
      { id: fresh('e'), authorId: 'stranger' },
      { id: fresh('e'), authorId: 'nobody' },
      { id: fresh('e'), authorId: 'dalton' },
      { id: fresh('e'), authorId: 'ana' },
      { id: entry, authorId: 'ana' },
    ]) {
      expect(ceilingForEntry(REGISTRY, posted), posted.authorId).toEqual({});
    }
    expect(ceilingForEntries(REGISTRY, [{ id: fresh('e'), authorId: 'stranger' }])).toEqual({});
  });

  it('holds a post a network sign-in wrote, and a burst holding one, to the runtime default', () => {
    const held = fresh('e-network');
    noteEntryHeldToDefault(held);
    expect(ceilingForEntry(REGISTRY, { id: held, authorId: 'dalton' })).toEqual({
      permissionCeiling: 'runtime-default',
    });
    expect(
      ceilingForEntries(REGISTRY, [
        { id: held, authorId: 'dalton' },
        { id: fresh('e'), authorId: 'dalton' },
      ])
    ).toEqual({ permissionCeiling: 'runtime-default' });
  });
});

describe('a turn a continuation’s hold clamped (DOR-3203)', () => {
  afterEach(() => setContinuationHoldDb(undefined));

  /** A chat whose latest turn was held, read back by a new process (a restart). */
  function heldAcrossRestart(chat: string) {
    const db = createTestDb();
    setContinuationHoldDb(db);
    noteTurnHold(chat, true);
    setContinuationHoldDb(db);
    return db;
  }

  it('runs at the default, marks nothing it posts, and leaves the hold as it was', async () => {
    const chat = fresh('woken-after-restart');
    const entry = fresh('woken-post');
    const db = heldAcrossRestart(chat);
    const runtime = wrapped({ [chat]: 'bypassPermissions' });
    await send(runtime, chat, ceilingForContinuation(chat));
    expect(lastTurnLevelOf(chat)).toEqual(DEFAULT);
    noteEntryLevel(entry, postLevelFor([chat]));
    expect(entryLevelOf(entry)).toEqual(DEFAULT);
    expect(entryLevelOf(entry)?.outsider).toBeUndefined();
    // Still held: the next continuation holds too (DOR-3037).
    setContinuationHoldDb(db);
    expect(lastTurnHeld(chat)).toBe(true);
  });

  it('is unlike a network hold, which marks the turn and records it as held', async () => {
    const chat = fresh('network-held');
    const db = createTestDb();
    setContinuationHoldDb(db);
    noteTurnHold(chat, false);
    await send(wrapped({ [chat]: 'bypassPermissions' }), chat, {
      permissionCeiling: 'runtime-default',
    });
    // What it hands on is its own level, with neither the hold nor the mark (DOR-3440).
    expect(postLevelFor([chat])).toEqual(FULL);
    expect(lastTurnLevelOf(chat)).toEqual(DEFAULT_OUTSIDER);
    setContinuationHoldDb(db);
    expect(lastTurnHeld(chat)).toBe(true);
  });
});
