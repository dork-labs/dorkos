/**
 * @vitest-environment node
 *
 * The home's `kit.call` sender against the computer's real kit server (spec
 * `space-computer-contract` §5.4, W13, D10): a drop after the call was sent,
 * then the same boot back, sends it again with the same `callId`, which joins
 * the run, so the tool runs once; a new boot answers `call_interrupted` and
 * sends nothing. The request itself waits with no timeout and sends `cancel`
 * when given up.
 */
import { describe, expect, it } from 'vitest';
import type { KitCallAnswer, KitCallRequest } from '@dorkos/shared/wire/kit';
import { KitServer } from '../../../session-relay/wire-clients/kit-server.js';
import { HubRelayRegistry } from '../../hub-relay-registry.js';
import { RELAY_COMPUTER_OFFLINE } from '../../relay-call-errors.js';
import { kitCallOver, type WireRequestPort } from '../../wire-requests.js';
import { KIT_CALL_INTERRUPTED } from '../kit-resend.js';
import { sendKitCall, type KitSenderDeps } from '../kit-sender.js';

/** One live connection, as the sender reads it from its deps. */
type KitCallChannel = NonNullable<ReturnType<KitSenderDeps['connection']>>;

const COMPUTER = 'box-made-up';
const BOOT_A = '01KJXYKJYW4N8QGQ5W4GB6YB0A';
const BOOT_B = '01KJXYKJYW4N8QGQ5W4GB6YB0B';

const CALL: KitCallRequest = {
  op: 'kit.call',
  callId: '01KJXYKJYW4N8QGQ5W4GB6YC01',
  agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
  sessionId: '5f0c1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
  tool: 'get_session_count',
  input: {},
  callerFacts: { agentLive: true },
};

const ANSWER: KitCallAnswer = { ok: true, output: { count: 2 } };

/** The computer's kit, with a tool that counts its runs and finishes when told. */
function computerKit() {
  let finish: (answer: KitCallAnswer) => void = () => undefined;
  let runs = 0;
  const kit = new KitServer(
    {
      runs: () => true,
      call: () => {
        runs += 1;
        return new Promise((resolve) => (finish = resolve));
      },
    },
    (name) => name,
    () => ({ homePath: '/data/made-up/agents/home' })
  );
  return { kit, runs: () => runs, finish: (answer: KitCallAnswer) => finish(answer) };
}

/** A live connection on `bootId` that hands each call to the kit, or drops once it is sent. */
function channelTo(kit: KitServer, bootId: string, drops = false): KitCallChannel {
  return {
    computerId: COMPUTER,
    bootId,
    kitCall: (request) => {
      const outcome = kit.outcomeOf(request);
      if (drops) return Promise.resolve({ ok: false, error: RELAY_COMPUTER_OFFLINE });
      return outcome.then((body) => ({ ok: true, body }));
    },
  };
}

/** The home's registry: one live connection now, and a way to promote the next. */
function home(first: KitCallChannel) {
  let live: KitCallChannel | null = first;
  const listeners = new Set<(channel: KitCallChannel) => void>();
  // The home's real registry, for what it tells when it drops a computer for good.
  const registry = new HubRelayRegistry(() => 0);
  const deps: KitSenderDeps = {
    connection: () => live,
    onPromoted: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onDrop: (listener) => registry.onDrop(listener),
  };
  const promote = (channel: KitCallChannel) => {
    live = channel;
    for (const listener of [...listeners]) listener(channel);
  };
  const drop = () => {
    live = null;
    registry.drop(COMPUTER);
  };
  return { deps, promote, drop, registry, listening: () => listeners.size };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('sendKitCall', () => {
  it('sends again to the same boot after a drop, joins the run, and the tool runs once', async () => {
    const computer = computerKit();
    const registry = home(channelTo(computer.kit, BOOT_A, true));
    const answer = sendKitCall(registry.deps, COMPUTER, CALL);
    await settle();
    registry.promote(channelTo(computer.kit, BOOT_A));
    await settle();
    computer.finish(ANSWER);
    expect(await answer).toEqual({ ok: true, body: ANSWER });
    expect(computer.runs()).toBe(1);
    expect(registry.listening()).toBe(0);
  });

  it('answers call_interrupted when the computer came back on a new boot, and sends nothing', async () => {
    const before = computerKit();
    const registry = home(channelTo(before.kit, BOOT_A, true));
    const answer = sendKitCall(registry.deps, COMPUTER, CALL);
    await settle();
    // The restarted computer's kit is a new process: a repeat there would run again.
    const after = computerKit();
    registry.promote(channelTo(after.kit, BOOT_B));
    expect(await answer).toEqual({ ok: true, body: KIT_CALL_INTERRUPTED });
    expect(before.runs()).toBe(1);
    expect(after.runs()).toBe(0);
  });
});

describe('sendKitCall when the computer is unlinked', () => {
  it('ends a call waiting on its answer, and one waiting for a reconnect, as call_interrupted', async () => {
    // One call still in flight on its connection, which the unlink closes.
    let close: () => void = () => undefined;
    const inFlight: KitCallChannel = {
      computerId: COMPUTER,
      bootId: BOOT_A,
      kitCall: () =>
        new Promise(
          (resolve) => (close = () => resolve({ ok: false, error: RELAY_COMPUTER_OFFLINE }))
        ),
    };
    const registry = home(inFlight);
    // Another listener on the same registry is still told: it takes several.
    const told: string[] = [];
    registry.registry.onDrop((id) => told.push(id));
    const waiting = sendKitCall(registry.deps, COMPUTER, CALL);
    // A second call whose connection already dropped, waiting for a reconnect.
    const dropped = home(channelTo(computerKit().kit, BOOT_A, true));
    const reconnecting = sendKitCall(dropped.deps, COMPUTER, CALL);
    await settle();
    registry.drop();
    close();
    dropped.drop();
    expect(await waiting).toEqual({ ok: true, body: KIT_CALL_INTERRUPTED });
    expect(await reconnecting).toEqual({ ok: true, body: KIT_CALL_INTERRUPTED });
    expect(told).toEqual([COMPUTER]);
    expect(registry.listening()).toBe(0);
  });
});

describe('kitCallOver', () => {
  /** A port that records what it sent and never answers on its own. */
  function port(agreed: string[]) {
    const sent: unknown[] = [];
    let answer: (result: { ok: true; body: unknown }) => void = () => undefined;
    const wire: WireRequestPort = {
      open: () => true,
      agreed: () => agreed as never,
      waiting: () => 0,
      mintId: () => 'r1',
      sendText: (text) => sent.push(JSON.parse(text)) > 0,
      answerTo: (_id, parse, timed) => {
        expect(timed).toBe(false);
        return new Promise(
          (resolve) => (answer = (r) => resolve({ ok: true, body: parse(r.body) }))
        );
      },
    };
    return { wire, sent, answer: (body: unknown) => answer({ ok: true, body }) };
  }

  it('waits with no timeout, and gives up by sending cancel when both agreed it', async () => {
    const { wire, sent } = port(['kit.call', 'call.cancel']);
    const abort = new AbortController();
    const outcome = kitCallOver(wire, CALL, abort.signal);
    abort.abort();
    expect(await outcome).toEqual({
      ok: false,
      error: { status: 499, code: 'internal', message: 'This call was given up.' },
    });
    expect(sent).toEqual([
      { type: 'request', id: 'r1', request: CALL },
      { type: 'cancel', id: 'r1' },
    ]);
  });

  it('refuses before sending when kit.call was not agreed', async () => {
    const { wire, sent } = port(['call.cancel']);
    expect(await kitCallOver(wire, CALL)).toMatchObject({
      ok: false,
      error: { code: 'needs_update', feature: 'kit.call' },
    });
    expect(sent).toEqual([]);
  });
});
