/**
 * @vitest-environment node
 *
 * The registry's own timing around one live instance (spec
 * `space-computer-contract` §4.4, step W7). The race rules between two copies
 * run both ways in the wire conformance suite (`wire-cases/instance.ts`);
 * these are the parts with no wire form: how long a proved dial may wait for
 * its first status, and when a run of refusals ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HUB_RELAY_AWAIT_STATUS_MS,
  HubRelayRegistry,
  type ChannelEnd,
  type ChannelEndLink,
} from '../hub-relay-registry.js';

const BOOT_A = '01KJXYKJYW4N8QGQ5W4GB6YB0A';
const BOOT_B = '01KJXYKJYW4N8QGQ5W4GB6YB0B';

/** One connection of `computer-1`, with the link the registry reads. */
function end(registry: HubRelayRegistry, reportsRuns = true) {
  const connection = {
    computerId: 'computer-1',
    connected: true as boolean,
    closed: false as boolean,
    close() {
      connection.connected = false;
      connection.closed = true;
      registry.forget(connection);
    },
  } satisfies ChannelEnd & { closed: boolean };
  const link: ChannelEndLink & { bootId: string | null; heardAt: number } = {
    reportsRuns,
    bootId: null,
    heardAt: Date.now(),
  };
  registry.noteLink(connection, link);
  registry.notePending(connection);
  return { connection, link };
}

describe('HubRelayRegistry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('closes a proved dial that sends no status in time, and keeps one that does', () => {
    const registry = new HubRelayRegistry(() => Date.now());
    const silent = end(registry);
    registry.proved(silent.connection);
    vi.advanceTimersByTime(HUB_RELAY_AWAIT_STATUS_MS - 1);
    expect(silent.connection.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(silent.connection.closed).toBe(true);

    const prompt = end(registry);
    registry.proved(prompt.connection);
    expect(registry.claim(prompt.connection, BOOT_A)).toBe('live');
    vi.advanceTimersByTime(HUB_RELAY_AWAIT_STATUS_MS);
    expect(prompt.connection.closed).toBe(false);
    expect(registry.connection('computer-1')).toBe(prompt.connection);
  });

  it('tells a run of refusals once, and again only after the computer had no live connection', () => {
    const registry = new HubRelayRegistry(() => Date.now());
    const told: string[] = [];
    registry.onDuplicate((id) => told.push(id));
    const live = end(registry);
    registry.proved(live.connection);
    registry.claim(live.connection, BOOT_A);
    live.link.bootId = BOOT_A;

    for (let copy = 0; copy < 3; copy += 1) {
      const second = end(registry);
      registry.proved(second.connection);
      expect(registry.claim(second.connection, BOOT_B)).toBe('refused');
    }
    expect(told).toEqual(['computer-1']);

    live.connection.close();
    const back = end(registry);
    registry.proved(back.connection);
    registry.claim(back.connection, BOOT_A);
    back.link.bootId = BOOT_A;
    const again = end(registry);
    registry.proved(again.connection);
    expect(registry.claim(again.connection, BOOT_B)).toBe('refused');
    expect(told).toEqual(['computer-1', 'computer-1']);
  });

  it('never makes a connection live from a status once it stopped waiting', () => {
    const registry = new HubRelayRegistry(() => Date.now());
    const late = end(registry);
    registry.proved(late.connection);
    vi.advanceTimersByTime(HUB_RELAY_AWAIT_STATUS_MS);
    expect(registry.claim(late.connection, BOOT_A)).toBe('refused');
    expect(registry.connection('computer-1')).toBeNull();
  });
});
