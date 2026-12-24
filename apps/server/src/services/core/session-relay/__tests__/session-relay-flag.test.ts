/**
 * @vitest-environment node
 *
 * The dialer's pin (DOR-2946): none while the Chat from the web experiment is
 * off or the owner has paused the link, so nothing dials either way; and
 * switching the experiment off closes a live relay at once.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ enabled: true, remoteAccess: true }));
vi.mock('../../config-manager.js', () => ({
  configManager: {
    get: vi.fn((key: string) => (key === 'sessionRelay' ? { enabled: state.enabled } : undefined)),
  },
}));

const fanOut = vi.hoisted(() => ({ broadcast: vi.fn() }));
vi.mock('../../event-fan-out.js', () => ({ eventFanOut: fanOut }));

import {
  dialablePin,
  sessionRelayDialer,
  sessionRelayPresence,
  sessionRelayEnabled,
  watchSessionRelaySwitch,
  wireSessionRelay,
} from '../index.js';
import { RelayDialer } from '../relay-dialer.js';
import {
  RELAY_HUB_COMPUTER_LINK,
  readRelayPin,
  withRelayPinLock,
  writeRelayPin,
  type RelayPin,
} from '../pin-store.js';

const PIN: RelayPin = {
  ...RELAY_HUB_COMPUTER_LINK,
  computerId: 'computer-1',
  hubOrigin: 'https://dalton.hub.example.test',
  hubKey: randomBytes(32).toString('base64url'),
  relaySecret: randomBytes(32).toString('base64url'),
  pinnedAt: '2026-10-16T21:00:00.000Z',
  computerName: 'Studio Mac',
  level: 'chat',
  paused: false,
};

beforeEach(() => {
  state.enabled = true;
  state.remoteAccess = true;
  wireSessionRelay({
    meshCore: () => undefined,
    origins: {},
    remoteAccessOn: () => state.remoteAccess,
    handOverTurn: () => undefined,
    stopTurn: async () => ({ outcome: 'not-running' as const, runtime: 'claude-code' }),
    answerTurn: () => false,
  });
});

describe('the pin the dialer may use', () => {
  it('is the pin, with the experiment on and the link not paused', () => {
    expect(sessionRelayEnabled()).toBe(true);
    expect(dialablePin(() => PIN)).toEqual(PIN);
  });

  it('is none while the experiment is off, even with a pin saved', () => {
    state.enabled = false;
    expect(sessionRelayEnabled()).toBe(false);
    // The pin is read first: only an agent computer's own link to its home skips the switches.
    expect(dialablePin(() => PIN)).toBeNull();
  });

  it('is none while Remote Access is off, even with a pin saved (DOR-3650)', () => {
    state.remoteAccess = false;
    // The pin is read first: only an agent computer's own link to its home skips the switches.
    expect(dialablePin(() => PIN)).toBeNull();
  });

  it('is none while the owner has paused the link', () => {
    expect(dialablePin(() => ({ ...PIN, paused: true }))).toBeNull();
  });

  it('is none without a pin', () => {
    expect(dialablePin(() => null)).toBeNull();
  });
});

describe('switching the experiment off', () => {
  it('closes the live relay at once, and ignores other settings and switching on', () => {
    const close = vi.spyOn(RelayDialer.prototype, 'close');
    sessionRelayDialer();
    let listener: ((change: { paths: readonly string[] }) => void) | undefined;
    watchSessionRelaySwitch(((fn: typeof listener) => {
      listener = fn;
      return () => undefined;
    }) as never);

    listener!({ paths: ['sessionRelay'] });
    expect(close).not.toHaveBeenCalled();

    state.enabled = false;
    listener!({ paths: ['ui.theme'] });
    expect(close).not.toHaveBeenCalled();
    listener!({ paths: ['sessionRelay.enabled'] });
    expect(close).toHaveBeenCalledTimes(1);
    close.mockRestore();
  });
});

describe('switching the experiment off pauses the link', () => {
  it('so switching it back on dials nothing until the owner resumes', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-switch-'));
    try {
      await writeRelayPin(PIN, home);
      let listener: ((change: { paths: readonly string[] }) => void) | undefined;
      watchSessionRelaySwitch(
        ((fn: typeof listener) => {
          listener = fn;
          return () => undefined;
        }) as never,
        home
      );
      state.enabled = false;
      listener!({ paths: ['sessionRelay'] });
      // The pause runs in the pin queue; wait for the queue to drain.
      await withRelayPinLock(() => undefined);
      expect(readRelayPin(home)?.paused).toBe(true);

      state.enabled = true;
      expect(dialablePin(() => readRelayPin(home))).toBeNull();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('does nothing without a pin', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-switch-'));
    try {
      let listener: ((change: { paths: readonly string[] }) => void) | undefined;
      watchSessionRelaySwitch(
        ((fn: typeof listener) => {
          listener = fn;
          return () => undefined;
        }) as never,
        home
      );
      state.enabled = false;
      listener!({ paths: ['sessionRelay.enabled'] });
      await withRelayPinLock(() => undefined);
      expect(readRelayPin(home)).toBeNull();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('the live presence', () => {
  it('goes out on the global stream to the owner’s windows, once per change', () => {
    const presence = sessionRelayPresence();
    presence.update({ connected: true, viewers: 1 });
    presence.update({ connected: true, viewers: 2 });
    presence.update({ connected: false, viewers: 0 });
    expect(fanOut.broadcast).toHaveBeenCalledTimes(2);
    const [event, data, audience] = fanOut.broadcast.mock.calls[0]!;
    expect(event).toBe('session_relay_presence');
    expect(data).toMatchObject({ active: true });
    expect(typeof audience).toBe('function');
    expect(fanOut.broadcast.mock.calls[1]![1]).toEqual({ active: false, devices: [] });
  });
});

describe('turning Remote Access off (DOR-3650)', () => {
  it('closes the live relay at once, and leaves it for other settings', () => {
    const close = vi.spyOn(RelayDialer.prototype, 'close');
    close.mockClear();
    sessionRelayDialer();
    let listener: ((change: { paths: readonly string[] }) => void) | undefined;
    watchSessionRelaySwitch(((fn: typeof listener) => {
      listener = fn;
      return () => undefined;
    }) as never);

    listener!({ paths: ['remoteAccess'] });
    expect(close).not.toHaveBeenCalled();

    state.remoteAccess = false;
    listener!({ paths: ['ui.theme'] });
    expect(close).not.toHaveBeenCalled();
    listener!({ paths: ['remoteAccess.enabled'] });
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('a switch that changes is a way in for an agent-computer pin (step W4)', () => {
  it('asks the dialer to keep the pin up, with no arguments, for Remote Access and the experiment only', () => {
    const keepUp = vi.spyOn(RelayDialer.prototype, 'keepUp');
    sessionRelayDialer();
    let listener: ((change: { paths: readonly string[] }) => void) | undefined;
    watchSessionRelaySwitch(((fn: typeof listener) => {
      listener = fn;
      return () => undefined;
    }) as never);
    listener!({ paths: ['ui.theme'] });
    expect(keepUp).not.toHaveBeenCalled();
    listener!({ paths: ['remoteAccess.enabled'] });
    listener!({ paths: ['sessionRelay'] });
    expect(keepUp).toHaveBeenCalledTimes(2);
    expect(keepUp.mock.calls.every((args) => args.length === 0)).toBe(true);
    keepUp.mockRestore();
  });
});
