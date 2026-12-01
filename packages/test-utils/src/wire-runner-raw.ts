/**
 * The runners' raw ends (spec `space-computer-contract` §12): a computer that
 * sends whatever a case hands it, in process and over the wire, and a computer
 * started as at boot, over the wire.
 *
 * @module test-utils/wire-runner-raw
 */
import { vi } from 'vitest';
import { Wire } from './relay-socket-pair.js';
import { WIRE_COMPUTER_ID, fakeComputer } from './wire-fakes.js';
import {
  CHAT_ONLY_HOME,
  HomeProcess,
  WAIT_STEP_MS,
  outcomeOf,
  settle,
  wireIdentity,
  wireReport,
} from './wire-runner-pieces.js';
import type {
  BootEnds,
  InProcessEnd,
  InProcessParts,
  OverWireParts,
  UncheckedEnds,
  WireInnerFrame,
  WireStart,
} from './wire-conformance.js';

/** A raw computer joined in process to `home`, sending whatever it is handed. */
export function uncheckedInProcess(
  parts: InProcessParts,
  options: WireStart,
  home: HomeProcess
): UncheckedEnds {
  const received: WireInnerFrame[] = [];
  let up = true;
  const end: InProcessEnd = {
    computerId: WIRE_COMPUTER_ID,
    get connected() {
      return up;
    },
    close: () => {
      if (!up) return;
      up = false;
      parts.homeClosed(home.state, end);
    },
  };
  const link =
    parts.homeLink(
      options.computer,
      home.fake,
      (text) => {
        if (!up) return false;
        received.push(JSON.parse(text));
        return true;
      },
      wireIdentity(options).homeRole,
      home.state,
      end
    ) ?? CHAT_ONLY_HOME;
  if (link.featuresFrame) received.push(JSON.parse(JSON.stringify(link.featuresFrame)));
  let nextId = 0;
  const deliver = (frame: object) => {
    if (up && link.read(JSON.stringify(frame)).kind === 'close') end.close();
  };
  const quiet = () =>
    settle(
      () => undefined,
      () => 0
    );
  const ends: UncheckedEnds = {
    home: home.view(
      () => link.agreed,
      () => up
    ),
    received: () => received,
    post: (call, id) => deliver({ type: 'call', id, call }),
    send: async (call, id) => {
      nextId += 1;
      const callId = id ?? `u${nextId}`;
      const before = received.length;
      deliver({ type: 'call', id: callId, call });
      await quiet();
      const answer = received
        .slice(before)
        .find((frame) => frame.type === 'call.result' && frame.id === callId);
      return outcomeOf(answer ?? {});
    },
    cancel: async (id) => {
      deliver({ type: 'cancel', id });
      await quiet();
    },
    heartbeat: async () => {
      deliver({ type: 'heartbeat' });
      await quiet();
    },
    settle: quiet,
    drop: () => end.close(),
    redial: async () => {
      end.close();
      return uncheckedInProcess(parts, options, home);
    },
    another: async (computer) =>
      uncheckedInProcess(parts, computer ? { ...options, computer } : options, home),
  };
  return ends;
}

/** A raw computer over the wire to `home`, sealing whatever it is handed. */
export function uncheckedOverWire(
  parts: OverWireParts,
  options: WireStart,
  home: HomeProcess
): UncheckedEnds {
  const wire = new Wire();
  const identity = wireIdentity(options);
  const homeEnd = parts.home(wire.hub, home.fake, identity, home.state);
  const raw = parts.rawComputer(wire.computer, options.computer, identity);
  wire.pump();
  let nextId = 0;
  const pumped = () =>
    settle(
      () => wire.pump(),
      () => wire.queue.length
    );
  return {
    home: home.view(
      () => homeEnd.agreedFeatures,
      () => homeEnd.connected
    ),
    received: () => raw.received,
    post: (call, id) => raw.send({ type: 'call', id, call }),
    send: async (call, id) => {
      nextId += 1;
      const callId = id ?? `u${nextId}`;
      const before = raw.received.length;
      raw.send({ type: 'call', id: callId, call });
      await pumped();
      const answer = raw.received
        .slice(before)
        .find((frame) => frame.type === 'call.result' && frame.id === callId);
      return outcomeOf(answer ?? {});
    },
    cancel: async (id) => {
      raw.send({ type: 'cancel', id });
      await pumped();
    },
    heartbeat: async () => {
      raw.send({ type: 'heartbeat' });
      await pumped();
    },
    settle: pumped,
    drop: () => wire.drop(),
    redial: async () => {
      wire.drop();
      return uncheckedOverWire(parts, options, home);
    },
    another: async (computer) =>
      uncheckedOverWire(parts, computer ? { ...options, computer } : options, home),
  };
}

/**
 * A computer started as at boot, over the wire: no `viewer_open`, every dial
 * met by a new home connection on a new socket pair (or, while unreachable,
 * by a socket that errors and closes, as a refused address does).
 *
 * @param parts - The server's real ends.
 * @param options - What both ends are started with.
 */
export function bootOverWire(parts: OverWireParts, options: WireStart): BootEnds {
  const identity = wireIdentity(options);
  const home = new HomeProcess(parts, options);
  const now = options.now ?? Date.now;
  const dials: number[] = [];
  let wire = new Wire();
  let homeEnd: ReturnType<OverWireParts['home']> | null = null;
  let down = false;
  const connect = () => {
    dials.push(now());
    wire = new Wire();
    const pair = wire;
    homeEnd = null;
    if (down) {
      pair.queue.push(() => {
        pair.computer.fire('error', new Error('unreachable'));
        pair.computer.lose();
      });
    } else {
      homeEnd = parts.home(pair.hub, home.fake, identity, home.state);
      pair.queue.push(() => pair.computer.fire('open'));
    }
    // Delivered as soon as the dial returns: 1 ms later on the faked clock, which
    // runs a timer set inside another timer no sooner than that.
    setTimeout(() => pair.pump(), 0);
    return pair.computer;
  };
  const computer = parts.computer(
    connect,
    fakeComputer(options.computer),
    options.now,
    identity,
    wireReport(options)
  );
  computer.boot();
  wire.pump();
  return {
    home: { connected: () => homeEnd?.connected === true },
    computer: { connected: () => computer.connected },
    dials: () => dials,
    unreachable: (on) => {
      down = on;
    },
    drop: () => wire.drop(),
    wait: (ms) => {
      for (let left = ms; left > 0; left -= WAIT_STEP_MS) {
        vi.advanceTimersByTime(Math.min(left, WAIT_STEP_MS));
        wire.pump();
      }
    },
    shutdown: () => {
      computer.close();
      wire.drop();
      home.state.stop();
    },
  };
}
