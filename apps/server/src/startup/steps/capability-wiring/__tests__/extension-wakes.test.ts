/**
 * The wake port startup sets over the run record's wake store (spec
 * `one-wake-and-watchers` §7, §7.6): it saves by the chat's own key, a mini
 * app stops only its own watches, removing a mini app ends every active watch
 * it holds and tells each chat once, and the port is set once. Real SQLite.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { wakeFires, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { EffectStore } from '../../../../services/runs/effects/effect-store.js';
import { WakeStore } from '../../../../services/runs/wakes/wake-store.js';
import { ENDED_EVENT_ID } from '../../../../services/runs/wakes/wake-ended.js';
import {
  linkSessionId,
  resetSessionKeys,
} from '../../../../services/session/resolution/session-key-registry.js';
import { createWakesPortSlot } from '../../../../services/extensions/wakes/wake-port.js';
import type { RecordAuditInput } from '../../../../services/record/audit/audit-trail.js';
import { wireExtensionWakes } from '../extension-wakes.js';

const APP = 'pr-watcher-demo';
const OTHER = 'other-watcher-demo';

let db: Db;
let wakes: WakeStore;
let live: Map<string, string>;

beforeEach(() => {
  db = createTestDb();
  wakes = new WakeStore(db, { effects: new EffectStore(db) });
  live = new Map();
  audited = [];
});

let audited: RecordAuditInput[];
/** The port as startup wires it, over this test's store and live runs, auditing into `audited`. */
const port = () => {
  const slot = createWakesPortSlot();
  wireExtensionWakes(
    {
      wakes,
      store: { liveRunOf: (id) => (live.has(id) ? ({ id: live.get(id) } as never) : undefined) },
    },
    slot,
    (line) => void audited.push(line)
  );
  return slot.get()!;
};
const register = (extensionId: string, sessionId = 'chat-demo-1') =>
  port().register(
    { sessionId, extensionId, label: 'PR #123 in acme/site' },
    { runId: 'run-demo-1', how: 'live-run' }
  );
const endedNotices = () =>
  db
    .select()
    .from(wakeFires)
    .all()
    .filter((row) => row.eventId === ENDED_EVENT_ID);

describe('the wake port over the wake store', () => {
  // Purpose: a watch names the chat by the key its runs and queue rows use.
  it('saves a registration under the chat’s own key', () => {
    // A new chat is born under its request id and gains its canonical id mid-turn.
    linkSessionId('request-id-demo', 'canonical-id-demo');
    try {
      expect(register(APP, 'request-id-demo').sessionId).toBe('canonical-id-demo');
    } finally {
      resetSessionKeys();
    }
  });

  // Purpose: Security's ask: until C10 the trail says the run is the chat's live run, not the call's own.
  it('records the run and how it was bound, in the store and the audit line', () => {
    const saved = register(APP);
    expect(wakes.get(saved.id)?.askedByRunId).toBe('run-demo-1');
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      action: 'wake.watch_registered',
      target: { type: 'wake_registration', id: saved.id },
    });
    expect(audited[0]!.change).toEqual(
      expect.arrayContaining([
        { field: 'runId', after: 'run-demo-1' },
        { field: 'runBinding', after: 'live-run' },
      ])
    );
  });

  // Purpose: removing a mini app ends exactly its active watches and tells each chat once.
  it('ends every active watch of a removed app, once each, and no other app’s', () => {
    const mine = [register(APP, 'chat-a'), register(APP, 'chat-b')];
    const theirs = register(OTHER, 'chat-a');
    const done = register(APP, 'chat-c');
    port().cancel(done.id, APP);

    expect(port().endForRemovedApp(APP)).toBe(2);
    for (const watch of mine) {
      expect(wakes.get(watch.id)).toMatchObject({ state: 'ended', endedBy: 'app_removed' });
    }
    expect(wakes.get(theirs.id)?.state).toBe('active');
    // One notice for the cancel, one for each removed watch; a second removal tells nobody again.
    expect(endedNotices()).toHaveLength(3);
    expect(port().endForRemovedApp(APP)).toBe(0);
    expect(endedNotices()).toHaveLength(3);
  });

  // Purpose: a watch that ended between the list and its end does not leave the app's others active.
  it('ends the rest when one watch ended after the list was read', () => {
    const [first, second] = [register(APP, 'chat-a'), register(APP, 'chat-b')];
    const list = wakes.list.bind(wakes);
    wakes.list = (filter, limit) => {
      const listed = list(filter, limit);
      // The first one expires (here: is cancelled) after it was listed, before removal ends it.
      if (wakes.get(first.id)?.state === 'active') wakes.end(first.id, 'cancelled', 'app', APP);
      return listed;
    };

    expect(port().endForRemovedApp(APP)).toBe(1);
    expect(wakes.get(second.id)).toMatchObject({ state: 'ended', endedBy: 'app_removed' });
  });

  // Purpose: a mini app stops only a watch it holds; another's reads as not there.
  it('cancels only a watch the app holds', () => {
    const theirs = register(OTHER);
    expect(() => port().cancel(theirs.id, APP)).toThrow('No such registration');
    expect(port().get(theirs.id, APP)).toBeUndefined();
    expect(port().cancel(register(APP).id, APP)).toMatchObject({
      state: 'cancelled',
      endedBy: 'app',
    });
  });

  // Purpose: the call's run is the run record's live run, and nothing when the chat has none.
  it('reads the chat’s live run', () => {
    live.set('chat-demo-1', 'run-1');
    expect(port().liveRunOf('chat-demo-1')).toBe('run-1');
    expect(port().liveRunOf('chat-quiet')).toBeUndefined();
  });

  // Purpose: startup sets the server's port once; a second boot step can't swap it.
  it('is wired once', () => {
    const slot = createWakesPortSlot();
    wireExtensionWakes({ wakes, store: { liveRunOf: () => undefined } }, slot);
    expect(slot.get()).toBeDefined();
    expect(() =>
      wireExtensionWakes({ wakes, store: { liveRunOf: () => undefined } }, slot)
    ).toThrow('already set');
  });
});
