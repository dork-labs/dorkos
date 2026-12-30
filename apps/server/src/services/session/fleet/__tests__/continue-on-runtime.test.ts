/**
 * A person continues a started chat on another runtime (ADR `261130-135004`,
 * spec `chat-continues-on-another-runtime` B, DOR-5552), over the real
 * registry, `session_metadata` and `chat_links` tables. Only the runtimes are
 * doubles, each declaring a real runtime's permission modes.
 */
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatLinks, eq, sessionBirthAllocations, sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import { initBoundary } from '../../../../lib/boundary.js';
import { RequiredSessionIdentityError } from '../../../../lib/replay/required-session-identity-error.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { CODEX_CAPABILITIES } from '../../../runtimes/codex/runtime-constants.js';
import { ChatLinkStore, rekeyChatLinksWithin, setChatLinkStore } from '../chat-link-store.js';
import { launchBindingSourceArgs } from '../../launch/resolve-chat-place.js';
import { RequiredLaunchWriteError } from '../../launch/prepare-turn-launch.js';
import { ownerRow, type RoomLaunchDeps } from '../../turn-port/room-launch.js';
import { moveDurableSessionIdentity } from '../../turn-identity/durable-rekey.js';
import { EffectStore } from '../../../runs/effects/effect-store.js';
import {
  continueRunInChat,
  continuedRoomRunIsCurrent,
} from '../../../runs/effects/move-waiting-run.js';
import { RunStore } from '../../../runs/run-store.js';
import { noteTurnHold, setContinuationHoldDb } from '../../../core/turn-power/continuation-hold.js';
import { resetHeldChatMarks, withHeldChatMark } from '../../../core/turn-power/held-chat-mark.js';
import { carryMovedChatMarks } from '../../../core/turn-power/seat-marks.js';
import { writeContinuationSettings } from '../../../core/runtime-seam/save-session-settings.js';
import { forgetSessionAliases, linkSessionId } from '../../resolution/session-key-registry.js';
import {
  continueOnAccount,
  continueOnRuntime,
  installRuntimeMove,
  runtimeMoveTargets,
} from '../continue-on-runtime.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

let db: Db;
let home: string;
let source: string;
const runtimes: Record<string, FakeAgentRuntime> = {};
const carryMarks = vi.fn();

function metadata(sessionId: string) {
  return db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, sessionId)).get();
}

function useProductionHolds() {
  setContinuationHoldDb(db);
  installRuntimeMove({
    carryMarks: carryMovedChatMarks,
    registry: runtimeRegistry,
    writeSettings: writeContinuationSettings,
  });
}

function clearCarriedSettings() {
  db.update(sessionMetadata)
    .set({ permissionMode: null, model: null, effort: null })
    .where(eq(sessionMetadata.sessionId, source))
    .run();
}

/** A runtime double declaring `modes` as its permission modes. */
function runtimeOf(type: string, modes: RuntimeCapabilities['permissionModes']): void {
  const runtime = new FakeAgentRuntime(type);
  const base = runtime.getCapabilities();
  runtime.getCapabilities.mockReturnValue({ ...base, type, permissionModes: modes });
  runtimeRegistry.register(runtime);
  runtimes[type] = runtime;
}

beforeEach(async () => {
  await initBoundary(realpathSync(tmpdir()));
  home = realpathSync(mkdtempSync(join(tmpdir(), 'move-runtime-')));
  db = createTestDb();
  runtimeRegistry.setDb(db);
  runtimeOf('claude-code', CLAUDE_CODE_CAPABILITIES.permissionModes);
  runtimeOf('codex', CODEX_CAPABILITIES.permissionModes);
  // A runtime that declares nothing below full autonomy.
  runtimeOf('opencode', {
    ...CODEX_CAPABILITIES.permissionModes,
    values: CODEX_CAPABILITIES.permissionModes.values.filter((d) => d.stop === 'autonomy'),
  });
  runtimeRegistry.setDefault('claude-code');
  runtimes['claude-code']!.getMessageHistory.mockResolvedValue([
    { id: 'm1', role: 'user', content: 'Ship the invoice page' },
    { id: 'm2', role: 'assistant', content: 'The form is done; the tests are next.' },
  ]);
  source = crypto.randomUUID();
  db.insert(sessionMetadata)
    .values({
      sessionId: source,
      runtime: 'claude-code',
      agentPath: home,
      // Full autonomy: never carried across runtimes.
      permissionMode: 'bypassPermissions',
      model: 'fixture-source-model',
      effort: 'high',
      modelLaunchState: 'established-v1',
      createdAt: new Date().toISOString(),
    })
    .run();
  setChatLinkStore(new ChatLinkStore(db));
  installRuntimeMove({
    carryMarks,
    registry: runtimeRegistry,
    writeSettings: writeContinuationSettings,
  });
});

afterEach(() => {
  setChatLinkStore(undefined);
  installRuntimeMove(undefined);
  setContinuationHoldDb(undefined);
  resetHeldChatMarks();
  vi.restoreAllMocks();
});

/** The id Codex declares at a stop. */
function codexModeAt(stop: 'ask' | 'act'): string {
  return CODEX_CAPABILITIES.permissionModes.values.find(
    (d) => d.stop === stop && d.axis !== 'working'
  )!.id;
}

describe('continueOnRuntime', () => {
  it('writes the new chat and its link with the summary, never above the old stop, and runs nothing', async () => {
    // Purpose: fails if the move starts a turn, carries autonomy across, or
    // saves the link without the summary the first message needs.
    const original = metadata(source);
    const moved = await continueOnRuntime(source, 'codex', 'user-ana');

    expect(moved).toMatchObject({ runtime: 'codex', cwd: home });
    expect(moved.sessionId).not.toBe(source);
    // A preference, not a binding: the first message binds it.
    expect(metadata(moved.sessionId)).toMatchObject({
      modelLaunchState: 'pending-v1',
      permissionMode: codexModeAt('act'),
      runtime: null,
      agentPath: null,
      launchOrigin: null,
      model: null,
      effort: null,
    });
    expect(metadata(source)).toEqual(original);
    const [link] = db.select().from(chatLinks).all();
    expect(link).toMatchObject({
      toSessionId: moved.sessionId,
      fromSessionId: source,
      why: 'person',
      fromRuntime: 'claude-code',
      toRuntime: 'codex',
      createdBy: 'user-ana',
    });
    expect(link!.seed).toContain('on Claude Code, which a person moved to Codex');
    expect(link!.seed).toContain('Ship the invoice page');
    expect(runtimes['claude-code']!.sendMessage).not.toHaveBeenCalled();
    expect(runtimes.codex!.sendMessage).not.toHaveBeenCalled();
    // The summary carries the old chat's words on, so the new chat carries its marks.
    expect(carryMarks).toHaveBeenCalledWith(expect.anything(), source, moved.sessionId);
  });

  it.each([
    [
      'the link cannot be written',
      () =>
        vi.spyOn(ChatLinkStore.prototype, 'insertWithin').mockImplementationOnce(() => {
          throw new Error('disk full');
        }),
      'disk full',
    ],
    [
      'the marks cannot be carried',
      () =>
        carryMarks.mockImplementationOnce(() => {
          throw new Error('disk full');
        }),
      'Try again.',
    ],
  ])('leaves nothing behind when %s', async (_when, fail, says) => {
    // Purpose: fails if the new chat's row, its marks and its link are not one transaction.
    fail();
    await expect(continueOnRuntime(source, 'codex', null)).rejects.toThrow(says);
    const rows = db.select().from(sessionMetadata).all();
    expect(rows.map((r) => r.sessionId)).toEqual([source]);
    expect(db.select().from(chatLinks).all()).toEqual([]);
  });

  it('starts a held chat’s move held, and a restart keeps it', async () => {
    // Purpose: fails if the new chat's marks live only in memory: after a
    // restart a turn nobody newly asked for would run unmarked.
    useProductionHolds();
    noteTurnHold(source, true);
    const moved = await continueOnRuntime(source, 'codex', null);
    // The restart: every in-memory record of the hold is gone.
    setContinuationHoldDb(db);
    resetHeldChatMarks();
    // A first message not sent from the chat box, and a later scheduled turn.
    for (const messageId of ['relay-msg-1', 'schedule-run-1']) {
      expect(withHeldChatMark(moved.sessionId, { messageId })?.carriedMarks?.outsider).toBe(true);
    }
  });

  it('shows a runtime with no mode at or below the chat’s stop as unavailable, and refuses it', async () => {
    // Purpose: fails if a runtime that would raise the chat's power can be picked.
    await expect(runtimeMoveTargets(source)).resolves.toEqual([
      { runtime: 'codex', available: true },
      { runtime: 'opencode', available: false, why: 'no_mode' },
    ]);
    await expect(continueOnRuntime(source, 'opencode', null)).rejects.toMatchObject({
      code: 'NO_MODE',
    });
    expect(db.select().from(chatLinks).all()).toEqual([]);
  });

  it('refuses a chat whose runtime’s history cannot be read, rather than send an empty summary', async () => {
    // Purpose: fails if a signed-out source quietly moves with no summary.
    runtimes['claude-code']!.getMessageHistory.mockRejectedValue(new Error('signed out'));
    await expect(continueOnRuntime(source, 'codex', null)).rejects.toMatchObject({
      code: 'HISTORY_UNREADABLE',
    });
    expect(db.select().from(chatLinks).all()).toEqual([]);
  });
});

// DOR-5190: admission's `continue` for an agent's chat whose account is out.
describe('continueOnAccount', () => {
  it('writes the new chat on the same runtime, its account_out link and a summary that names no account', async () => {
    const original = metadata(source);
    const newId = await continueOnAccount(source, 'out', '2026-12-01T09:00:00.000Z');

    // The same runtime keeps the old chat's own stop.
    expect(metadata(newId)).toMatchObject({
      modelLaunchState: 'pending-v1',
      permissionMode: 'bypassPermissions',
      model: 'fixture-source-model',
      effort: 'high',
      runtime: null,
    });
    expect(metadata(source)).toEqual(original);
    const [link] = db.select().from(chatLinks).all();
    expect(link).toMatchObject({
      toSessionId: newId,
      fromSessionId: source,
      why: 'account_out',
      fromRuntime: 'claude-code',
      toRuntime: 'claude-code',
      createdBy: null,
    });
    expect(link!.seed).toContain('its previous account');
    expect(link!.seed).toContain('Ship the invoice page');
    expect(link!.seed).not.toMatch(/\.claude|projects\//);
    expect(carryMarks).toHaveBeenCalledWith(expect.anything(), source, newId);
    expect(runtimes['claude-code']!.sendMessage).not.toHaveBeenCalled();
  });

  it('never makes a second chat: the unstarted one is used again, and a started one refuses', async () => {
    const first = await continueOnAccount(source, 'signed-out', null);
    db.update(sessionMetadata)
      .set({ modelLaunchState: null, model: 'fixture-legacy-destination' })
      .where(eq(sessionMetadata.sessionId, first))
      .run();
    const legacy = metadata(first);
    setChatLinkStore(new ChatLinkStore(db));
    expect(await continueOnAccount(source, 'out', null)).toBe(first);
    expect(db.select().from(chatLinks).all()).toHaveLength(1);
    expect(metadata(first)).toEqual(legacy);

    // The first chat's run took its seed: work sent to the old chat now follows
    // the move (`followChat`), so the old chat is never forked again.
    new ChatLinkStore(db).takeSeed(first, 'run-1');
    await expect(continueOnAccount(source, 'out', null)).rejects.toMatchObject({
      code: 'ALREADY_MOVED',
    });
    expect(db.select().from(chatLinks).all()).toHaveLength(1);
    expect(metadata(first)).toEqual(legacy);
  });

  it('makes one chat for two runs that ask at once: the second waits for the first’s', async () => {
    // Purpose: fails if the check for an earlier move and its save are apart,
    // so two runs reading the old chat's history together each fork it.
    const [first, second] = await Promise.all([
      continueOnAccount(source, 'out', null),
      continueOnAccount(source, 'out', null),
    ]);
    expect(second).toBe(first);
    expect(db.select().from(chatLinks).all()).toHaveLength(1);
    expect(metadata(first)?.modelLaunchState).toBe('pending-v1');
  });

  it('makes no chat when the old chat’s records cannot be read', async () => {
    // Purpose: fails if an automatic move goes on without the records. The run then waits, as for
    // any refusal (`continue-in-new-chat.test.ts`).
    useProductionHolds();
    const unreadable = createTestDb();
    unreadable.$client.exec('ALTER TABLE session_metadata RENAME TO session_metadata_gone');
    setContinuationHoldDb(unreadable);
    await expect(continueOnAccount(source, 'out', null)).rejects.toMatchObject({
      code: 'RECORDS_UNREADABLE',
    });
    expect(db.select().from(chatLinks).all()).toEqual([]);
    expect(
      db
        .select()
        .from(sessionMetadata)
        .all()
        .map((row) => row.sessionId)
    ).toEqual([source]);
  });

  it('stamps the hold when it is the first metadata write, and rolls it back with the link', async () => {
    useProductionHolds();
    clearCarriedSettings();
    noteTurnHold(source, true);
    const original = metadata(source);
    vi.spyOn(ChatLinkStore.prototype, 'insertWithin').mockImplementationOnce(() => {
      throw new Error('fixture link write failed');
    });
    await expect(continueOnAccount(source, 'out', null)).rejects.toThrow(
      'fixture link write failed'
    );
    expect(db.select().from(sessionMetadata).all()).toEqual([original]);
    expect(db.select().from(chatLinks).all()).toEqual([]);
    const moved = await continueOnAccount(source, 'out', null);
    expect(metadata(moved)).toMatchObject({
      runtime: null,
      modelLaunchState: 'pending-v1',
      lastTurnHeld: true,
      permissionMode: null,
      model: null,
    });
    expect(metadata(source)).toEqual(original);
  });

  it('reserves a link-only move and transfers its birth after the first run took its seed', async () => {
    useProductionHolds();
    clearCarriedSettings();
    const moved = await continueOnAccount(source, 'out', null);
    const links = new ChatLinkStore(db);
    const link = links.linkTo(moved);
    expect(link?.seed).toContain('Ship the invoice page');
    expect(metadata(moved)).toBeUndefined();
    expect(links.pendingBirth(moved)).toEqual({
      kind: 'continuation-link',
      sessionId: moved,
      allocationCreatedAt: link?.createdAt,
    });
    expect(await continueOnAccount(source, 'out', null)).toBe(moved);
    expect(links.linkTo(moved)).toEqual(link);
    const seed = links.takeSeed(moved, 'fixture-waiting-run');
    expect(seed?.seedContext).toContain('Ship the invoice page');

    await expect(
      runtimeRegistry.persistSessionRuntime(moved, 'claude-code', { kind: 'interactive' })
    ).rejects.toThrow('Session birth write refused');
    const args = launchBindingSourceArgs(
      { session: { bound: false, runtime: runtimes['claude-code']! } },
      undefined,
      undefined,
      { sessionId: moved }
    );
    expect(
      await runtimeRegistry.persistSessionRuntime(
        moved,
        'claude-code',
        { kind: 'interactive' },
        home,
        ...args
      )
    ).toBe(true);
    expect(metadata(moved)).toMatchObject({
      runtime: 'claude-code',
      modelLaunchState: 'pending-v1',
    });
    expect(links.pendingBirth(moved)).toBeUndefined();
    expect(links.linkTo(moved)).toMatchObject({ seed: null, seedTakenBy: 'fixture-waiting-run' });
  });

  it('keeps a previously saved account move and its subsequent ordinary bind unmarked', async () => {
    const links = new ChatLinkStore(db);
    const toSessionId = 'fixture-legacy-link';
    db.transaction((tx) =>
      links.insertWithin(tx, {
        toSessionId,
        fromSessionId: source,
        why: 'account_out',
        fromRuntime: 'claude-code',
        toRuntime: 'claude-code',
        createdAt: '2026-11-19T00:00:00.000Z',
        createdBy: null,
        seed: 'prior seed',
      })
    );
    expect(await continueOnAccount(source, 'out', null)).toBe(toSessionId);
    expect(links.pendingBirth(toSessionId)).toBeUndefined();
    await runtimeRegistry.persistSessionRuntime(toSessionId, 'claude-code', {
      kind: 'interactive',
    });
    expect(metadata(toSessionId)?.modelLaunchState).toBeNull();
    expect(links.linkTo(toSessionId)?.seed).toBe('prior seed');
  });

  it('uses the exact admitted room account move even when another run already took the seed', async () => {
    useProductionHolds();
    clearCarriedSettings();
    const moved = await continueOnAccount(source, 'out', null);
    const links = new ChatLinkStore(db);
    expect(links.takeSeed(moved, 'earlier-local-run')).toBeDefined();
    const expected = links.pendingBirth(moved);
    const runs = new RunStore(db, { epoch: '01ARZ3NDEKTSV4RRFFQ69G5FAV' });
    const effects = new EffectStore(db);
    const origin = { kind: 'room', externalAuthor: false } as const;
    const run = runs.create({ chatKey: source, status: 'queued', openedBy: 'caller', origin });
    const sameMove = continueRunInChat(
      { runs, effects, takeSeed: (id, runId) => links.takeSeed(id, runId) },
      run.id,
      moved,
      {
        from: { id: 'meadow', label: 'Meadow' },
        to: { id: 'orchard', label: 'Orchard' },
        why: 'out',
      }
    );
    expect(sameMove).toMatchObject({ run: { id: run.id } });
    expect(sameMove?.seedContext).toBeUndefined();

    expect(() => moveDurableSessionIdentity(moved, 'fixture-native-alias', () => true)).toThrow(
      RequiredSessionIdentityError
    );
    expect(() => moveDurableSessionIdentity('fixture-native-alias', moved, () => true)).toThrow(
      RequiredSessionIdentityError
    );
    expect(() =>
      moveDurableSessionIdentity(source, 'fixture-canonical-source', () => true)
    ).not.toThrow();
    db.transaction((tx) => rekeyChatLinksWithin(tx, source, 'fixture-canonical-source'));
    expect(links.linkTo(moved)?.fromSessionId).toBe('fixture-canonical-source');

    const deps: RoomLaunchDeps = {
      runtimes: runtimeRegistry,
      runtimeTypeOf: async () => 'claude-code',
      continuedRoomRunIsCurrent: (tx, request) => continuedRoomRunIsCurrent(tx, runs, request),
    };
    const request = {
      runId: run.id,
      attempt: run.attempt,
      sessionId: moved,
      origin,
      room: { roomId: 'fixture-room', authorId: 'fixture-author', agentPath: home, bound: true },
    } as Parameters<typeof ownerRow>[1];
    await expect(
      ownerRow(deps, { ...request, accountRef: 'meadow' }, 'claude-code').record(moved, true)
    ).rejects.toThrow(RequiredLaunchWriteError);
    expect(metadata(moved)).toBeUndefined();
    expect(links.pendingBirth(moved)).toEqual(expected);

    await ownerRow(deps, { ...request, accountRef: 'orchard' }, 'claude-code').record(moved, true);
    expect(metadata(moved)).toMatchObject({
      runtime: 'claude-code',
      modelLaunchState: 'pending-v1',
    });
    expect(links.pendingBirth(moved)).toBeUndefined();
    expect(links.linkTo(moved)).toMatchObject({ seed: null, seedTakenBy: 'earlier-local-run' });
  });
});

function saveAt(toSessionId: string, firstSave: Parameters<ChatLinkStore['saveMove']>[1]) {
  new ChatLinkStore(db).saveMove(
    {
      toSessionId,
      fromSessionId: 'fixture-other-chat',
      why: 'person',
      fromRuntime: 'codex',
      toRuntime: 'claude-code',
      createdAt: new Date().toISOString(),
      createdBy: null,
      seed: 'fixture summary',
    },
    firstSave
  );
}

it('rejects an occupied destination before the first-write callback can touch it', () => {
  const original = metadata(source);
  const firstSave = vi.fn();
  expect(() => saveAt(source, firstSave)).toThrow('The continuation destination already exists.');
  expect(firstSave).not.toHaveBeenCalled();
  expect(metadata(source)).toEqual(original);
  expect(db.select().from(chatLinks).all()).toEqual([]);
});

it('rejects both names of a rekeyed destination even if no row is under either', () => {
  const filingId = 'fixture-filing-id';
  const canonicalId = 'fixture-canonical-id';
  linkSessionId(filingId, canonicalId);
  try {
    const firstSave = vi.fn();
    for (const id of [filingId, canonicalId]) {
      expect(() => saveAt(id, firstSave)).toThrow('The continuation destination already exists.');
      expect(metadata(id)).toBeUndefined();
    }
    expect(firstSave).not.toHaveBeenCalled();
    expect(db.select().from(chatLinks).all()).toEqual([]);
  } finally {
    forgetSessionAliases(filingId);
  }
});
