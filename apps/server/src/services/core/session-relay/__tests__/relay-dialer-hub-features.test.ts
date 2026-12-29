/**
 * @vitest-environment node
 *
 * The computer's half of the hello (spec `space-computer-contract` §4.1, W1,
 * DOR-5164): the REAL dialer against a raw home that runs the real handshake
 * and then seals whatever the test hands it. The agreed set is fixed once, by
 * the first sealed frame after `finish`, and never widens past what both
 * signed lists name. It reads agent-computer frames only under a pin that
 * says `agent-computer`, and dials the path its pin names (step W2).
 */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RelaySealedFrameSchema,
  SESSION_RELAY_FEATURES,
  decodeRelayFrame,
  encodeRelayFrame,
} from '@dorkos/shared/session-relay';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { answerHello, pinnableKey, type PendingHubChannel, type RelayChannel } from '../channel.js';
import { RelayDialer } from '../relay-dialer.js';
import { RELAY_HUB_COMPUTER_LINK, readRelayPin, type RelayPin } from '../pin-store.js';
import { RELAY_SERVED_FEATURES } from '../relay-request-server.js';
import { HubFeatureLink } from '../wire-clients/hub-features.js';
import { ComputerRules } from '../rules-copy/computer-rules.js';
import { RULES } from '../rules-copy/__tests__/rules-fixture.js';
import { encodeRulesCopyBody } from '@dorkos/shared/wire/rules';
import { EMPTY_REPORT, type ComputerReportSource } from '../wire-clients/status-reporter.js';

const ORIGIN = 'https://home.example.test';
const LATER = '2099-01-01T00:00:00.000Z';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YM9J';
const SESSION = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';
const CHAT_ONLY = [...SESSION_RELAY_FEATURES];

const hubKey = generateKeyPairSync('ed25519').privateKey;
const computerKey: KeyObject = generateKeyPairSync('ed25519').privateKey;

/** The real dialer against a home the test drives frame by frame, reading `readPin`. */
function rawHome(
  features: readonly string[],
  readPin?: () => RelayPin | null,
  report?: ComputerReportSource,
  rules?: (pin: RelayPin) => ComputerRules
) {
  const wire = new Wire();
  const dialed: string[] = [];
  const pin: RelayPin = {
    ...RELAY_HUB_COMPUTER_LINK,
    role: 'agent-computer',
    computerId: 'computer-1',
    hubOrigin: ORIGIN,
    hubKey: pinnableKey(hubKey),
    relaySecret: randomBytes(32).toString('base64url'),
    pinnedAt: '2026-11-27T21:00:00.000Z',
    computerName: 'Build box',
    level: 'chat',
    paused: false,
  };
  let pending: PendingHubChannel | null = null;
  let channel: RelayChannel | null = null;
  const received: { type: string; [key: string]: unknown }[] = [];
  wire.hub.on('message', (data: unknown) => {
    const text = String(data);
    if (!pending) {
      const answered = answerHello(text, 'computer-1', {
        sign: (bytes) => sign(null, bytes, hubKey),
        origin: ORIGIN,
      });
      if (!answered.ok || !answered.pending) throw new Error('the hello was refused');
      pending = answered.pending;
      wire.hub.send(encodeRelayFrame(answered.answer)!);
      return;
    }
    const sealed = decodeRelayFrame(text, RelaySealedFrameSchema)!;
    if (!channel) {
      channel = pending.acceptFinish(sealed, pinnableKey(computerKey));
      return;
    }
    received.push(JSON.parse(channel.open(sealed)!));
  });
  const dialer = new RelayDialer({
    readPin: readPin ?? (() => pin),
    ownerExists: () => true,
    computerKey: () => computerKey,
    appVersion: '0.143.0',
    server: {
      features: () => features,
      handle: () => undefined,
      closeAll: () => undefined,
      endStream: () => false,
    },
    connect: (url) => {
      dialed.push(url);
      return wire.computer;
    },
    ...(report ? { report: () => report } : {}),
    ...(rules ? { rules: rules(pin) } : {}),
  });
  dialer.onViewerOpen(LATER);
  wire.computer.fire('open');
  wire.pump();
  /** Seal one inner frame as the home, without sending it. */
  const seal = (frame: unknown) => encodeRelayFrame(channel!.seal(JSON.stringify(frame))!)!;
  const send = (text: string) => {
    wire.hub.send(text);
    wire.pump();
  };
  return { wire, dialer, received, seal, send, dialed, pin };
}

describe('the computer’s half of the hello', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('agrees only what both signed lists name: a frame naming more never widens the set', () => {
    const home = rawHome([...CHAT_ONLY, 'tools.list', 'zz.unknown']);
    home.send(
      home.seal({ type: 'features', features: ['tools.list', 'tools.call', 'zz.unknown'] })
    );
    expect(home.dialer.agreedFeatures).toEqual(['tools.list']);
    expect(home.dialer.connected).toBe(true);
  });

  it('reads a pin from before roles as before: the hub’s path, and no agent-computer frame', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-v2-pin-'));
    try {
      const { role: _r, dialPath: _d, linkedVia: _l, ...rest } = RELAY_HUB_COMPUTER_LINK;
      const v2 = {
        ...rest,
        v: 2,
        computerId: 'computer-1',
        hubOrigin: ORIGIN,
        hubKey: pinnableKey(hubKey),
        relaySecret: randomBytes(32).toString('base64url'),
        pinnedAt: '2026-10-16T21:00:00.000Z',
        computerName: 'Studio Mac',
      };
      fs.mkdirSync(path.join(home, 'session-relay'), { recursive: true });
      fs.writeFileSync(path.join(home, 'session-relay', 'pin.json'), JSON.stringify(v2));
      const raw = rawHome([...CHAT_ONLY, 'tools.list'], () => readRelayPin(home));
      expect(raw.dialed).toEqual([`wss://home.example.test/api/relay/computer`]);
      expect(raw.dialer.connected).toBe(true);
      raw.send(raw.seal({ type: 'features', features: ['tools.list'] }));
      expect(raw.dialer.connected).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('dials the path its pin names', () => {
    const { pin } = rawHome(CHAT_ONLY);
    const atMac = rawHome(CHAT_ONLY, () => ({ ...pin, dialPath: '/relay/computer' }));
    expect(atMac.dialed).toEqual(['wss://home.example.test/relay/computer']);
  });

  it('agrees nothing until the frame arrives', () => {
    const home = rawHome([...CHAT_ONLY, 'tools.list']);
    expect(home.dialer.agreedFeatures).toEqual([]);
  });

  it('closes on a second features frame', () => {
    const home = rawHome([...CHAT_ONLY, 'tools.list']);
    home.send(home.seal({ type: 'features', features: ['tools.list'] }));
    home.send(home.seal({ type: 'features', features: ['tools.list', 'tools.call'] }));
    expect(home.dialer.connected).toBe(false);
  });

  it('closes on a features frame that is not the first frame after finish', () => {
    const home = rawHome([...CHAT_ONLY, 'tools.list']);
    home.send(home.seal({ type: 'viewers', count: 1 }));
    home.send(home.seal({ type: 'features', features: ['tools.list'] }));
    expect(home.dialer.connected).toBe(false);
    expect(home.dialer.agreedFeatures).toEqual([]);
  });

  it('closes on a replayed features frame', () => {
    const home = rawHome([...CHAT_ONLY, 'tools.list']);
    const frame = home.seal({ type: 'features', features: ['tools.list'] });
    home.send(frame);
    expect(home.dialer.connected).toBe(true);
    home.send(frame);
    expect(home.dialer.connected).toBe(false);
  });

  it('keeps today’s strict reading when it named no agent-computer feature', () => {
    const home = rawHome(CHAT_ONLY);
    home.send(home.seal({ type: 'features', features: ['tools.list'] }));
    expect(home.dialer.connected).toBe(false);
  });

  it('believes a feature named in a refusal only when this build knows it', async () => {
    const home = rawHome([...CHAT_ONLY, 'tools.list']);
    home.send(home.seal({ type: 'features', features: ['tools.list'] }));
    const list = { op: 'tools.list', agentId: AGENT, sessionId: SESSION } as const;
    const outcomes = [];
    for (const feature of ['zz.bogus', 'tools.list']) {
      const outcome = home.dialer.call(list);
      home.wire.pump();
      const { id } = home.received.filter((frame) => frame.type === 'call').at(-1)!;
      const error = { status: 501, code: 'needs_update', message: 'Update.', feature };
      home.send(home.seal({ type: 'call.result', id, ok: false, error }));
      outcomes.push(await outcome);
    }
    expect(outcomes).toEqual([
      { ok: false, error: { status: 501, code: 'needs_update', message: 'Update.' } },
      {
        ok: false,
        error: { status: 501, code: 'needs_update', message: 'Update.', feature: 'tools.list' },
      },
    ]);
  });

  it('answers a home request it does not serve with needs_update, and stays connected', () => {
    const home = rawHome([...CHAT_ONLY, 'agents.sync']);
    home.send(home.seal({ type: 'features', features: ['agents.sync'] }));
    home.send(
      home.seal({
        type: 'request',
        id: 'r1',
        request: { op: 'agents.sync', agentId: AGENT, remove: true },
      })
    );
    expect(home.received).toContainEqual({
      type: 'error',
      id: 'r1',
      ok: false,
      error: expect.objectContaining({ status: 501, code: 'needs_update', feature: 'agents.sync' }),
    });
    expect(home.dialer.connected).toBe(true);
  });

  it('takes a rules copy the pinned home key signed, and refuses one its own key signed (G1)', () => {
    const rules = (pin: RelayPin) =>
      new ComputerRules({
        pin: () => pin,
        agents: { holds: () => true },
        leases: { holds: () => true },
        disk: { write: async () => undefined, remove: async () => undefined },
      });
    const home = rawHome([...CHAT_ONLY, 'rules.copy'], undefined, undefined, rules);
    home.send(home.seal({ type: 'features', features: ['rules.copy'] }));
    const encoded = encodeRulesCopyBody({
      version: 2,
      computerId: 'computer-1',
      agentId: AGENT,
      runId: AGENT,
      sessionId: SESSION,
      lifeMs: 60_000,
      phase: 'turn',
      rules: RULES,
    });
    if (!encoded.ok) throw new Error(encoded.reason);
    const put = (id: string, key: KeyObject) =>
      home.send(
        home.seal({
          type: 'request',
          id,
          request: {
            op: 'rules.put',
            runId: AGENT,
            copy: new TextDecoder().decode(encoded.bytes),
            signature: sign(null, encoded.bytes, key).toString('base64url'),
          },
        })
      );
    put('r1', hubKey);
    put('r2', computerKey);
    expect(home.received).toContainEqual({
      type: 'result',
      id: 'r1',
      ok: true,
      body: { runId: AGENT, version: 2 },
    });
    expect(home.received).toContainEqual(
      expect.objectContaining({
        type: 'error',
        id: 'r2',
        error: expect.objectContaining({ status: 403 }),
      })
    );
    expect(home.dialer.connected).toBe(true);
  });

  it.each(['session.send', 'session.interrupt', 'interaction.respond'])(
    'refuses %s on an agent-computer pin: its turns go only through the turn port',
    (op) => {
      const home = rawHome(CHAT_ONLY);
      const request =
        op === 'interaction.respond'
          ? { op, sessionId: SESSION, answer: { kind: 'answer', toolCallId: 't1', answers: {} } }
          : op === 'session.send'
            ? { op, sessionId: SESSION, content: 'hello' }
            : { op, sessionId: SESSION };
      home.send(home.seal({ type: 'request', id: 'r1', request }));
      expect(home.received).toContainEqual(
        expect.objectContaining({
          type: 'error',
          id: 'r1',
          error: expect.objectContaining({ code: 'not_supported' }),
        })
      );
      expect(home.dialer.connected).toBe(true);
    }
  );

  it('M1: names what it reports with in its own hello on an agent-computer pin with a report, and only then', () => {
    const report: ComputerReportSource = {
      bootId: () => AGENT,
      bootKey: () => 'K'.repeat(43),
      runs: () => ({ ...EMPTY_REPORT, runtimes: [] }),
    };
    const named = (home: ReturnType<typeof rawHome>) =>
      (JSON.parse(home.wire.computer.sent[0]!) as { features: string[] }).features;
    const REPORTS = [
      'computer.status',
      'computer.status.runs',
      'computer.status.refusals',
      'call.cancel',
    ];

    const agent = rawHome(RELAY_SERVED_FEATURES, undefined, report);
    expect(named(agent)).toEqual([...RELAY_SERVED_FEATURES, ...REPORTS]);
    // No report source: today's hello.
    expect(named(rawHome(RELAY_SERVED_FEATURES))).toEqual([...RELAY_SERVED_FEATURES]);
    // A `computer` pin: today's hello, report or not.
    const { pin } = agent;
    const mac = rawHome(RELAY_SERVED_FEATURES, () => ({ ...pin, role: 'computer' }), report);
    expect(named(mac)).toEqual([...RELAY_SERVED_FEATURES]);
  });

  it('makes call ids that keep increasing across connections when the wall clock steps back', () => {
    const idOf = (link: HubFeatureLink) => {
      const sent: string[] = [];
      link.read(JSON.stringify({ type: 'features', features: ['tools.list'] }));
      void link.call({ op: 'tools.list', agentId: AGENT, sessionId: SESSION }, (text) => {
        sent.push(text);
        return true;
      });
      return (JSON.parse(sent[0]!) as { id: string }).id;
    };
    const named = [...CHAT_ONLY, 'tools.list'];
    const before = idOf(new HubFeatureLink(named, 'agent-computer'));
    vi.setSystemTime(Date.now() - 60 * 60_000);
    const after = idOf(new HubFeatureLink(named, 'agent-computer'));
    expect(after > before).toBe(true);
  });

  it('takes a proved connection to a home that will never take a status as the end of a run of refusals', () => {
    const report: ComputerReportSource = {
      bootId: () => AGENT,
      bootKey: () => 'K'.repeat(43),
      runs: () => ({ ...EMPTY_REPORT, runtimes: [] }),
    };
    const named = [...CHAT_ONLY, 'computer.status', 'computer.status.runs', 'call.cancel'];
    const accepted = (first: object) => {
      let told = 0;
      const link = new HubFeatureLink(named, 'agent-computer', {
        report,
        send: () => true,
        onAccepted: () => (told += 1),
      });
      link.read(JSON.stringify(first));
      link.closeAll();
      return told;
    };
    // A home with the experiment off sends no features frame.
    expect(accepted({ type: 'viewers', count: 0 })).toBe(1);
    // A home that serves no reporting (W6 and before) agrees none.
    expect(accepted({ type: 'features', features: ['tools.list'] })).toBe(1);
    // A home that takes statuses accepts only by answering one.
    expect(
      accepted({ type: 'features', features: ['computer.status', 'computer.status.runs'] })
    ).toBe(0);
  });
});
