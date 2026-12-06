/**
 * @vitest-environment node
 *
 * The placements' sync columns (spec `space-computer-contract` §9, W11) on the
 * real store: a version only rises and is recorded before a put goes, the
 * answered folders land only for the computer the agent is placed on and the
 * version sent last, and a remove forgets them first.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { PlacementSync } from '../placement-sync.js';
import { SpaceComputerStore } from '../record-store.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const PATHS = { homePath: '/data/agent-computer/agents/a/home', deskPath: '/data/a/desk' };

let db: Db;
let sync: PlacementSync;
let h1: string;
let h2: string;

/** Place `agentId` on `hostId` through the one placement writer, as W18's move will. */
function place(agentId: string, hostId: string): void {
  sync.place(agentId, hostId, '2026-12-01T00:00:00.000Z');
}

beforeEach(() => {
  db = createTestDb();
  const store = new SpaceComputerStore(db);
  const linked = (channel: string) =>
    store.createLinked({
      channelComputerId: channel,
      name: channel,
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    }).id;
  h1 = linked('computer-1');
  h2 = linked('computer-2');
  sync = new PlacementSync(db);
});

describe('PlacementSync', () => {
  it('records a version before the put and only ever raises it', () => {
    place(AGENT, h1);
    expect(sync.beginSync(h1, AGENT, 1)).toBe(true);
    expect(sync.beginSync(h1, AGENT, 1)).toBe(false);
    expect(sync.beginSync(h1, AGENT, 3)).toBe(true);
    expect(sync.beginSync(h1, AGENT, 2)).toBe(false);
    expect(sync.placement(AGENT)?.factsVersion).toBe(3);
  });

  it('writes the answered folders only for the version sent last', () => {
    place(AGENT, h1);
    sync.beginSync(h1, AGENT, 2);
    expect(sync.synced(h1, AGENT, 1, PATHS)).toBe(false);
    expect(sync.placement(AGENT)?.homePath).toBeNull();
    expect(sync.synced(h1, AGENT, 2, PATHS)).toBe(true);
    expect(sync.placement(AGENT)).toMatchObject({ hostId: h1, ...PATHS, factsVersion: 2 });
  });

  it('writes nothing for an answer that arrives after the agent moved', () => {
    place(AGENT, h1);
    sync.beginSync(h1, AGENT, 1);
    place(AGENT, h2);
    expect(sync.synced(h1, AGENT, 1, PATHS)).toBe(false);
    expect(sync.beginSync(h1, AGENT, 2)).toBe(false);
    expect(sync.leaving(h1, AGENT)).toBe(false);
    expect(sync.placement(AGENT)).toMatchObject({ hostId: h2, homePath: null, factsVersion: 2 });
  });

  it('places through one writer: a new computer forgets the folders and raises the version, the same one changes nothing', () => {
    sync.place(AGENT, h1);
    sync.beginSync(h1, AGENT, 1);
    sync.synced(h1, AGENT, 1, PATHS);
    sync.place(AGENT, h1);
    expect(sync.placement(AGENT)).toMatchObject({ hostId: h1, factsVersion: 1, ...PATHS });
    sync.place(AGENT, h2);
    expect(sync.placement(AGENT)).toMatchObject({
      hostId: h2,
      factsVersion: 2,
      homePath: null,
      deskPath: null,
    });
    // No answer from the old computer matches any more.
    expect(sync.synced(h1, AGENT, 1, PATHS)).toBe(false);
  });

  it('raises the version when the agent leaves, so an earlier put’s answer records nothing', () => {
    place(AGENT, h1);
    sync.beginSync(h1, AGENT, 3);
    expect(sync.leaving(h1, AGENT)).toBe(true);
    expect(sync.placement(AGENT)?.factsVersion).toBe(4);
    expect(sync.synced(h1, AGENT, 3, PATHS)).toBe(false);
    expect(sync.placement(AGENT)?.homePath).toBeNull();
  });

  it('forgets the folders when the agent leaves, and lists by computer', () => {
    place(AGENT, h1);
    sync.beginSync(h1, AGENT, 1);
    sync.synced(h1, AGENT, 1, PATHS);
    expect(sync.placedOn(h1).map((one) => one.agentId)).toEqual([AGENT]);
    expect(sync.placedOn(h2)).toEqual([]);
    expect(sync.leaving(h1, AGENT)).toBe(true);
    expect(sync.placement(AGENT)).toMatchObject({ homePath: null, deskPath: null });
  });
});
