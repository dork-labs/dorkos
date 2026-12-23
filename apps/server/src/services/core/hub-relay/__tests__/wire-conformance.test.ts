/**
 * @vitest-environment node
 *
 * The wire conformance suite (spec `space-computer-contract` §12, step W3) on
 * this server's real pieces: in process, the home's `AgentComputerLink` and
 * the computer's `HubFeatureLink` joined with no channel; over the wire, the
 * real `HubComputerConnection` and `RelayDialer` with the real channel
 * cryptography. `@dorkos/test-utils` holds the cases and the runners; this
 * file only hands them the parts, since that package never imports the server.
 *
 * The home's connection takes what the computer is from the home's record
 * through the endpoint's own `recordedConnection` (step W2), and the dialer
 * from its pin, so the identity cases run the production path. Each home is a
 * real `HomeComputers` over its own registry and the case's clock (step W7),
 * and writes its computer record to the case's log.
 */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import { afterAll, expect } from 'vitest';
import {
  WIRE_COMPUTER_ID,
  wireBootKey,
  wireConformance,
  type WireHomeState,
  type WireForwardingOptions,
  type WireIdentity,
  type WireParts,
  type WireReadBacking,
  type WireRecordLog,
  type WireReport,
  type WireRole,
} from '@dorkos/test-utils/wire-conformance';
import { pinnableKey } from '../../session-relay/channel.js';
import { RelayDialer } from '../../session-relay/relay-dialer.js';
import { RELAY_HUB_COMPUTER_LINK, type RelayPin } from '../../session-relay/pin-store.js';
import { HubFeatureLink, helloFeatures } from '../../session-relay/wire-clients/hub-features.js';
import {
  EMPTY_REPORT,
  type ComputerReportSource,
} from '../../session-relay/wire-clients/status-reporter.js';
import { AgentComputerLink } from '../agent-computer-hello.js';
import { HubComputerConnection } from '../computer-connection.js';
import { HomeComputers } from '../computer-status/home-computers.js';
import { HubRelayRegistry } from '../hub-relay-registry.js';
import { LinkedComputerSchema } from '../computer-store.js';
import { HOME_CALLS, recordedConnection } from '../relay-endpoint.js';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { WireCase } from '@dorkos/test-utils/wire-conformance';
import { rawComputerOn } from './raw-computer.js';
import { AgentComputerReadServer } from '../../session-relay/agent-computer-server.js';
import { SessionLockManager } from '../../../session/session-lock.js';
import { ForwardingRuntime } from '../forwarding-runtime/forwarding-runtime.js';
import { connectionChannel } from '../forwarding-runtime/forwarding-runtimes.js';
import { ReadSlots } from '../forwarding-runtime/read-slots.js';
import type { ReadChannel } from '../forwarding-runtime/read-channel.js';
import { COPIES_ROOT, agentsComputer, agentsHome } from './wire-agents-parts.js';
import { rulesParts } from './wire-rules-parts.js';
import type { ComputerRules } from '../../session-relay/rules-copy/computer-rules.js';

const ORIGIN = 'https://home.example.test';
const LATER = '2099-01-01T00:00:00.000Z';
const hubKey = generateKeyPairSync('ed25519').privateKey;
const computerKey: KeyObject = generateKeyPairSync('ed25519').privateKey;
/** A key neither end pinned: what a forged end proves itself with (H7). */
const strangerKey: KeyObject = generateKeyPairSync('ed25519').privateKey;
/** The experiment is on: only the home's record decides. */
const EXPERIMENT_ON = () => true;

/** A home's view of its computers, on the case's clock, writing to the case's log. */
class TestHome implements WireHomeState {
  readonly home: HomeComputers;

  constructor(now: (() => number) | undefined, records: WireRecordLog) {
    const steady = now ?? (() => performance.now());
    const wall = now ?? (() => Date.now());
    this.home = new HomeComputers(new HubRelayRegistry(steady), { steady, wall });
    this.home.setRecord({
      seen: (computerId, at) => records.seen.push({ computerId, at }),
      hello: (computerId, hello) =>
        records.hello.push({
          computerId,
          features: [...hello.features],
          appVersion: hello.appVersion,
        }),
      duplicate: (computerId) => records.duplicate.push(computerId),
      refused: (computerId, run) => records.refused.push({ computerId, ...run }),
    });
  }

  present(computerId: string): boolean {
    return this.home.present(computerId);
  }

  lastHeardAt(computerId: string): string | null {
    return this.home.presence.lastHeardAt(computerId);
  }

  latest(computerId: string) {
    const report = this.home.reports.latest(computerId);
    return report
      ? {
          bootId: report.bootId,
          statusId: report.statusId,
          runtimes: report.runs.runtimes.map((runtime) => runtime.type),
        }
      : null;
  }

  reportedFacts(computerId: string) {
    return this.home.reports.latest(computerId)?.runs.facts ?? [];
  }

  stop(): void {
    this.home.presence.stop();
  }
}

/** The real home behind a case's state. */
const homeOf = (state: WireHomeState): HomeComputers => (state as TestHome).home;

/** What the computer reports: its boot, its boot key, and its runtimes (the test runtime by default). */
const reportOf = (report: WireReport): ComputerReportSource => ({
  bootId: () => report.bootId,
  bootKey: () => report.bootKey ?? wireBootKey(report.bootId),
  runs: () => ({
    ...EMPTY_REPORT,
    runtimes: (report.runtimes?.() ?? ['test']).map((type) => ({ type })),
    ...report.facts?.(),
  }),
});

/** The computer's pin, linked as `role`. */
const pinAs = (role: WireRole): RelayPin => ({
  ...RELAY_HUB_COMPUTER_LINK,
  role,
  computerId: WIRE_COMPUTER_ID,
  hubOrigin: ORIGIN,
  hubKey: pinnableKey(hubKey),
  relaySecret: randomBytes(32).toString('base64url'),
  pinnedAt: '2026-11-28T00:00:00.000Z',
  computerName: 'Build box',
  level: 'chat',
  paused: false,
});

/** The home's stored record of the computer, as `role`. */
const recordAs = (role: WireRole) =>
  LinkedComputerSchema.parse({
    v: 2,
    role,
    linkedVia: 'https',
    computerId: 'computer-1',
    secretHash: randomBytes(32).toString('base64url'),
    computerKey: pinnableKey(computerKey),
    linkedAt: '2026-11-28T00:00:00.000Z',
  });

/** The key each end proves itself with. */
const keysOf = (identity: WireIdentity) => ({
  home: identity.forged === 'home' ? strangerKey : hubKey,
  computer: identity.forged === 'computer' ? strangerKey : computerKey,
});

const homeState = (now: (() => number) | undefined, records: WireRecordLog) =>
  new TestHome(now, records);

/** The computer's real read server, over a case's runtimes and chats (step W8). */
const readServer = (backing: WireReadBacking) =>
  new AgentComputerReadServer({
    runtime: (type) => (Object.hasOwn(backing.runtimes, type) ? backing.runtimes[type]! : null),
    locate: async (sessionId) => {
      const chat = Object.hasOwn(backing.chats, sessionId) ? backing.chats[sessionId] : undefined;
      const runtime = chat ? backing.runtimes[chat.runtime] : undefined;
      return chat && runtime
        ? {
            runtime,
            cwd: chat.cwd,
            internalId: sessionId,
            ctx: { cwd: chat.cwd, permissionMode: 'default' },
          }
        : null;
    },
    folder: async (cwd) => cwd,
  });

/** The home's real forwarding runtime, over a case's channel (step W8). */
const forwarding = (options: WireForwardingOptions) =>
  new ForwardingRuntime({
    hostId: '01KJXYKJYW4N8QGQ5W4GB6YH05',
    runtimeType: options.runtimeType,
    computerName: () => 'Build box',
    channel: options.channel as () => ReadChannel | null,
    present: () => options.channel() !== null,
    bootId: options.bootId,
    reportedFolders: () => options.folders,
    slots: new ReadSlots(),
    locks: new SessionLockManager(),
    boundTo: () => null,
    offerAsk: () => undefined,
  });

/** The home's sync over a case's state (step W11). */
const agentsHomeOf: WireParts['inProcess']['agentsHome'] = (disk, state, channel, facts) =>
  agentsHome(disk, homeOf(state), channel, facts);

afterAll(() => fs.rmSync(COPIES_ROOT, { recursive: true, force: true }));

/** The home's rules copies and the computer's (step W10), on the suite's keys. */
const { rulesHome, rulesComputer } = rulesParts(
  {
    home: hubKey,
    stranger: strangerKey,
    pinned: pinnableKey(hubKey),
    computerId: WIRE_COMPUTER_ID,
  },
  homeOf
);

const parts: WireParts = {
  inProcess: {
    homeState,
    readServer,
    forwarding,
    agentsHome: agentsHomeOf,
    agentsComputer,
    rulesHome,
    rulesComputer,
    homeLink: (hello, calls, send, role, state, end) => {
      const home = homeOf(state);
      const options = { ...recordedConnection(recordAs(role), EXPERIMENT_ON), calls, home };
      const link = AgentComputerLink.open(
        options,
        { features: hello, appVersion: '0.143.0' },
        send,
        end
      );
      if (link) {
        home.registry.notePending(end);
        home.registry.proved(end);
      }
      return link;
    },
    homeClosed: (state, end) => homeOf(state).registry.forget(end),
    computerHello: (served, role, report, reads, agents, rules) =>
      helloFeatures(served, role, () => (report ? reportOf(report) : null), reads, agents, rules),
    computerLink: (named, role, send, report, rules) =>
      new HubFeatureLink(named, role, {
        send,
        report: report ? reportOf(report) : null,
        ...(rules ? { onRenewals: (renewals) => rules.renew(renewals) } : {}),
      }),
  },
  overWire: {
    homeState,
    readServer,
    forwarding,
    agentsHome: agentsHomeOf,
    agentsComputer,
    rulesHome,
    rulesComputer,
    home: (socket, calls, identity, state) => {
      const key = keysOf(identity).home;
      const home = homeOf(state);
      const connection: HubComputerConnection = new HubComputerConnection({
        socket,
        signer: { sign: (data) => sign(null, data, key), origin: ORIGIN },
        ...recordedConnection(recordAs(identity.homeRole), EXPERIMENT_ON),
        calls,
        home,
        onOpen: (opened) => home.registry.proved(opened),
        onClose: (closed) => home.registry.forget(closed),
      });
      home.registry.notePending(connection);
      return {
        get connected() {
          return connection.connected;
        },
        get agreedFeatures() {
          return connection.agreedFeatures;
        },
        channel: () => connectionChannel(connection),
        agents: () => connection,
        rules: () => connection,
      };
    },
    computer: (connect, server, now, identity, report, reads, agents, rules) => {
      const pin = pinAs(identity.pinRole);
      const dialer = new RelayDialer({
        readPin: () => pin,
        ownerExists: () => true,
        computerKey: () => keysOf(identity).computer,
        appVersion: '0.143.0',
        server,
        ...(reads ? { reads: reads as unknown as AgentComputerReadServer } : {}),
        ...(agents ? { agents } : {}),
        ...(rules ? { rules: rules as ComputerRules } : {}),
        connect,
        now,
        report: () => (report ? reportOf(report) : null),
      });
      return {
        get connected() {
          return dialer.connected;
        },
        get agreedFeatures() {
          return dialer.agreedFeatures;
        },
        get duplicate() {
          return dialer.homeProblem === 'duplicate';
        },
        call: (call, signal) => dialer.call(call, signal),
        open: () => void dialer.onViewerOpen(LATER),
        boot: () => dialer.keepUp(),
        close: () => dialer.close(),
      };
    },
    rawComputer: (socket, features, identity) =>
      rawComputerOn(socket, features, {
        computerId: WIRE_COMPUTER_ID,
        hubOrigin: ORIGIN,
        hubKey: pinnableKey(hubKey),
        computerKey: keysOf(identity).computer,
      }),
  },
};

wireConformance(parts);

/**
 * The home's real list of what it speaks (W11): a placed agent's facts reach
 * its computer, and the runtime it says would run the agent comes back (PR2).
 */
const ON_THE_REAL_HOME: WireCase = {
  name: 'W11: the home’s own list names the facts and the launch facts, so a placed agent is synced',
  run: async (runner) => {
    const agentId = '01KJXYKJYW4N8QGQ5W4GB6YA01';
    const ends = await runner.start({
      computer: [...SESSION_RELAY_FEATURES],
      home: HOME_CALLS.features,
      agents: {
        facts: { [agentId]: { name: 'scout' } },
        placed: [agentId],
        runtimes: { registered: ['claude-code'], defaultType: 'claude-code' },
      },
    });
    await ends.settle();
    expect(ends.home.agreed()).toEqual(
      expect.arrayContaining(['agents.sync', 'agents.sync.facts', 'agents.sync.launch'])
    );
    expect(ends.agents?.placement(agentId)?.homePath).not.toBeNull();
    expect(ends.agents?.claim(agentId)).toBe(agentId);
    expect(ends.agents?.launch(agentId)).toMatchObject({ known: true, runtime: 'claude-code' });
  },
};

wireConformance(parts, [ON_THE_REAL_HOME]);
