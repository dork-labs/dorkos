/**
 * @vitest-environment node
 *
 * The registry's own timing and lists around one live instance (spec
 * `space-computer-contract` §4.4, step W7). The race rules between two copies
 * run both ways in the wire conformance suite (`wire-cases/instance.ts`);
 * these are the parts with no wire form: how long a proved dial may wait for
 * its first status, which dial is closed to make room, when a run of refusals
 * ends, and when a connection is first sent what a live one is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HUB_RELAY_AWAIT_STATUS_MS,
  HUB_RELAY_MAX_PENDING_DIALS,
  HubRelayRegistry,
  type ChannelEnd,
  type ChannelEndLink,
} from '../hub-relay-registry.js';

/** Boots of `computer-1`: one per process. */
const BOOTS = ['A', 'B', 'C', 'D', 'E'].map((b) => `01KJXYKJYW4N8QGQ5W4GB6YB0${b}`);
const KEY = 'digest-of-a-boot-key';

/** A registry whose live connection is heard while `heard.now` says so. */
function registry() {
  const heard = { now: true };
  const made = new HubRelayRegistry(() => Date.now());
  made.readHeardFrom(() => heard.now);
  return { registry: made, heard };
}

/** One connection of `computer-1`, with the link the registry reads. */
function end(registry: HubRelayRegistry, reportsRuns = true) {
  const connection = {
    computerId: 'computer-1',
    connected: true as boolean,
    closed: false as boolean,
    wentLive: 0,
    close() {
      connection.connected = false;
      connection.closed = true;
      registry.forget(connection);
    },
    live() {
      connection.wentLive += 1;
    },
  } satisfies ChannelEnd & { closed: boolean; wentLive: number };
  const link: { -readonly [K in keyof ChannelEndLink]: ChannelEndLink[K] } = {
    reportsRuns,
    bootId: null,
    bootKeyDigest: null,
    statusAt: null,
  };
  registry.noteLink(connection, link);
  registry.notePending(connection);
  return { connection, link };
}

/** Prove `one` and give it its first status, as the home does. */
function goLive(registry: HubRelayRegistry, one: ReturnType<typeof end>, bootId: string) {
  registry.proved(one.connection);
  const claimed = registry.claim(one.connection, { bootId, bootKeyDigest: KEY });
  if (claimed === 'live')
    Object.assign(one.link, { bootId, bootKeyDigest: KEY, statusAt: Date.now() });
  return claimed;
}

describe('HubRelayRegistry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('closes a proved dial that sends no status in time, and keeps one that does', () => {
    const { registry: home } = registry();
    const silent = end(home);
    home.proved(silent.connection);
    vi.advanceTimersByTime(HUB_RELAY_AWAIT_STATUS_MS - 1);
    expect(silent.connection.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(silent.connection.closed).toBe(true);

    const prompt = end(home);
    expect(goLive(home, prompt, BOOTS[0]!)).toBe('live');
    vi.advanceTimersByTime(HUB_RELAY_AWAIT_STATUS_MS);
    expect(prompt.connection.closed).toBe(false);
    expect(home.connection('computer-1')).toBe(prompt.connection);
  });

  it('never closes a proved dial waiting for its status to make room for unproved ones', () => {
    const { registry: home } = registry();
    const waiting = end(home);
    home.proved(waiting.connection);
    const unproved = Array.from({ length: HUB_RELAY_MAX_PENDING_DIALS + 2 }, () => end(home));
    expect(waiting.connection.closed).toBe(false);
    // The unproved ones still make room among themselves.
    expect(unproved.filter((one) => one.connection.closed)).toHaveLength(2);
    expect(goLive(home, waiting, BOOTS[0]!)).toBe('live');
  });

  it('sends a dial nothing a live connection is sent until it is live', () => {
    const { registry: home } = registry();
    const reporting = end(home);
    home.proved(reporting.connection);
    expect(reporting.connection.wentLive).toBe(0);
    home.claim(reporting.connection, { bootId: BOOTS[0]!, bootKeyDigest: KEY });
    expect(reporting.connection.wentLive).toBe(1);
  });

  it('tells a run of refusals once, however many boots the copies name, and again after the computer had no live connection', () => {
    const { registry: home } = registry();
    const told: string[] = [];
    home.onDuplicate((id) => told.push(id));
    const live = end(home);
    goLive(home, live, BOOTS[0]!);

    for (const boot of BOOTS.slice(1)) {
      expect(goLive(home, end(home), boot)).toBe('refused');
    }
    expect(told).toEqual(['computer-1']);

    live.connection.close();
    goLive(home, end(home), BOOTS[0]!);
    expect(goLive(home, end(home), BOOTS[1]!)).toBe('refused');
    expect(told).toEqual(['computer-1', 'computer-1']);
  });

  it('lets any boot take over once the live one is no longer heard', () => {
    const { registry: home, heard } = registry();
    const live = end(home);
    goLive(home, live, BOOTS[0]!);
    expect(goLive(home, end(home), BOOTS[1]!)).toBe('refused');
    heard.now = false;
    expect(goLive(home, end(home), BOOTS[2]!)).toBe('live');
    expect(live.connection.closed).toBe(true);
  });

  it('never makes a connection live from a status once it stopped waiting', () => {
    const { registry: home } = registry();
    const late = end(home);
    home.proved(late.connection);
    vi.advanceTimersByTime(HUB_RELAY_AWAIT_STATUS_MS);
    expect(home.claim(late.connection, { bootId: BOOTS[0]!, bootKeyDigest: KEY })).toBe('refused');
    expect(home.connection('computer-1')).toBeNull();
  });
});
