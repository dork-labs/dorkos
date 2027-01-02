/**
 * A made-up home for the computer entry's turn tests (W20 S2): the real home
 * end of the sealed channel (`HubComputerConnection`) over the in-memory
 * socket pair, which signs rules copies and sends turn requests. It takes no
 * test runner, so the crash test's child process uses it too.
 *
 * @module __tests__/fixtures/computer-entry-wire/home
 */
import { randomBytes, sign, type KeyObject } from 'node:crypto';
import type { RunFact } from '@dorkos/shared/turn-port';
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import { AGENT_COMPUTER_FEATURES } from '@dorkos/shared/wire/features';
import {
  encodePauseConfigFrame,
  parseAgentPauseAnswer,
  parseConfigChangedAnswer,
  type PauseConfigRequest,
} from '@dorkos/shared/wire/pause-config';
import {
  encodeRulesFrame,
  parseRulesAnswer,
  type RulesCopy,
  type RulesPut,
} from '@dorkos/shared/wire/rules';
import {
  encodeTurnStartFrame,
  parseTurnStartAnswer,
  type TurnControlRequest,
} from '@dorkos/shared/wire/turns';
import { Wire } from '@dorkos/test-utils/relay-socket-pair';
import { pinnableKey } from '../../../services/core/session-relay/channel.js';
import {
  RELAY_HUB_COMPUTER_LINK,
  computerSigningKey,
  writeRelayPin,
} from '../../../services/core/session-relay/pin-store.js';
import {
  AGENT,
  copyOf,
  signed,
} from '../../../services/core/session-relay/rules-copy/__tests__/rules-fixture.js';
import { HubComputerConnection } from '../../../services/core/hub-relay/computer-connection.js';
import { HomeComputers } from '../../../services/core/hub-relay/computer-status/home-computers.js';
import { HubRelayRegistry } from '../../../services/core/hub-relay/hub-relay-registry.js';
import type { HomeCallServer } from '../../../services/core/hub-relay/agent-computer-hello.js';
import {
  sendTurnControl,
  turnStartOf,
} from '../../../services/core/hub-relay/__tests__/wire-turns-parts.js';

const ORIGIN = 'https://home.example.test';
const COMPUTER_ID = 'computer-tide';

/** The home, its one computer's data folder, and what it heard. */
export class TestHome {
  readonly heard: RelayCall[] = [];
  private readonly registry = new HubRelayRegistry(() => Date.now());
  private readonly homes = new HomeComputers(this.registry, {
    steady: () => Date.now(),
    wall: () => Date.now(),
  });
  /** How long each runner lease it grants for the agent lasts; 0 grants none. */
  leaseMs = 300_000;
  /** Never answer a record while set, so the computer keeps owing it. */
  holdRecords = false;
  private readonly wires: Wire[] = [];
  private connection: HubComputerConnection | undefined;
  private pumping: ReturnType<typeof setInterval> | undefined;

  /**
   * Make a home.
   *
   * @param key - Its signing key.
   * @param dorkHome - The computer's data folder.
   * @param mute - Never answer a run's facts, so the computer keeps owing them.
   */
  constructor(
    private readonly key: KeyObject,
    private readonly dorkHome: string,
    private readonly mute = false
  ) {
    this.homes.setLeases(() =>
      this.leaseMs > 0 ? [{ agentId: AGENT, lifeMs: this.leaseMs }] : []
    );
  }

  /** Link the data folder to this home, as an agent computer. */
  async pin(): Promise<void> {
    await writeRelayPin(
      {
        ...RELAY_HUB_COMPUTER_LINK,
        role: 'agent-computer',
        computerId: COMPUTER_ID,
        hubOrigin: ORIGIN,
        hubKey: pinnableKey(this.key),
        relaySecret: randomBytes(32).toString('base64url'),
        pinnedAt: '2026-12-24T09:00:00.000Z',
        computerName: 'Tide box',
        level: 'chat',
        paused: false,
      },
      this.dorkHome
    );
  }

  /** Answer one dial, and pass frames both ways until {@link close}. */
  readonly connect = (_url: string) => {
    const wire = new Wire();
    const calls: HomeCallServer = {
      features: AGENT_COMPUTER_FEATURES,
      serve: async (call) => {
        this.heard.push(call);
        if (this.mute && call.op === 'run.fact') await new Promise(() => undefined);
        if (this.holdRecords && call.op === 'records.put') await new Promise(() => undefined);
        return { ok: true };
      },
    };
    this.connection = new HubComputerConnection({
      socket: wire.hub,
      computer: {
        computerId: COMPUTER_ID,
        computerKey: pinnableKey(computerSigningKey(this.dorkHome)),
      },
      signer: { sign: (data) => sign(null, data, this.key), origin: ORIGIN },
      home: this.homes,
      role: 'agent-computer',
      agentComputers: () => true,
      calls,
      onOpen: (opened) => this.registry.proved(opened),
    });
    this.wires.push(wire);
    queueMicrotask(() => wire.computer.fire('open'));
    this.pumping ??= setInterval(() => {
      for (const one of this.wires) one.pump();
    }, 1);
    return wire.computer;
  };

  /** Stop passing frames. */
  close(): void {
    clearInterval(this.pumping);
    this.pumping = undefined;
  }

  /** The computer's latest status, once it sent one. */
  status() {
    return this.homes.reports.latest(COMPUTER_ID)?.runs;
  }

  /** The facts it heard about a run, in order. */
  facts(runId: string): RunFact[] {
    return this.heard.flatMap((call) =>
      call.op === 'run.fact' && call.fact.runId === runId ? [call.fact as RunFact] : []
    );
  }

  /** Wait until the computer says it holds the agent's runner lease. */
  async leased(): Promise<void> {
    const until = Date.now() + 10_000;
    while (!this.homes.reports.latest(COMPUTER_ID)?.leasesHeld.has(AGENT)) {
      if (Date.now() > until) throw new Error('the computer took no lease');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /** Tell the computer about the one agent its runs are for; the home it chose for it. */
  async syncAgent(): Promise<string> {
    const synced = await this.live().syncAgent({
      op: 'agents.sync',
      agentId: AGENT,
      factsVersion: 1,
      authorId: null,
      manifest: { id: AGENT, name: 'tide-reader', runtime: 'test-mode' },
      files: [{ name: 'SOUL.md', text: 'You read the tides.' }],
      packages: [],
    });
    if (synced.ok && 'homePath' in synced.body) return synced.body.homePath;
    throw new Error(`the agent was not synced: ${JSON.stringify(synced)}`);
  }

  /** Pause the agent on the computer, resume it, or send it settings; the computer's answer. */
  async change(request: PauseConfigRequest): Promise<unknown> {
    const answer = await this.live().sendControl(
      [request.op === 'config.changed' ? 'config.changed' : 'agent.pause'],
      (id) => encodePauseConfigFrame(id, request),
      request.op === 'config.changed'
        ? parseConfigChangedAnswer(request)
        : parseAgentPauseAnswer(request)
    );
    return answer.ok ? answer.body : answer.error;
  }

  /** Sign a run's rules copy and put it on the computer. */
  async putCopy(runId: string, over: Partial<RulesCopy> = {}): Promise<void> {
    const copy = copyOf({ computerId: COMPUTER_ID, runId, ...over });
    const put: RulesPut = { op: 'rules.put', ...signed(this.key, copy) };
    const answer = await this.live().sendControl(
      ['rules.copy'],
      (id) => encodeRulesFrame(id, put),
      (body) => parseRulesAnswer(put, body)
    );
    if (!answer.ok) throw new Error(`the copy was refused: ${JSON.stringify(answer.error)}`);
  }

  /**
   * Start a run in the agent's folder, as its words or a `/compact`; the
   * computer's answer. `over` changes who sent it.
   */
  async start(
    runId: string,
    cwd: string,
    compact = false,
    over: Partial<ReturnType<typeof turnStartOf>['run']> = {}
  ): Promise<unknown> {
    const start = turnStartOf(runId);
    const { content, ...run } = start.run;
    const says = compact ? { commandIntent: { id: 'compact' as const } } : { content };
    const request = { ...start, run: { ...run, ...says, cwd, ...over } };
    const answer = await this.live().sendControl(
      ['turn.start', 'turn.start.run'],
      (id) => encodeTurnStartFrame(id, request),
      parseTurnStartAnswer
    );
    return answer.ok ? answer.body : answer.error;
  }

  /** Send a stop, an answer or the end of chats; the computer's answer. */
  async control(request: TurnControlRequest): Promise<unknown> {
    const answer = await sendTurnControl(this.live(), request);
    return answer.ok ? answer.body : answer.error;
  }

  private live(): HubComputerConnection {
    if (!this.connection) throw new Error('the computer has not dialled');
    return this.connection;
  }
}
