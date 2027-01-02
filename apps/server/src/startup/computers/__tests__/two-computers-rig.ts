/**
 * A home and its agent computers over the in-memory wire (spec
 * `space-computer-contract` §9, step W18): the home composed as startup
 * composes it (the computer records, the runs and their outbox, the rules
 * copies, the tools server, the audit log), and each computer a {@link Box}.
 *
 * The home's parts are one per process, so a suite makes one home and gives
 * each case its own computers and agent. Time is Vitest's: {@link TestHome.pass}
 * moves it a second at a time, delivers what is in flight, and checks at every
 * step that no two computers hold the lease of one agent.
 */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate as realTick } from 'node:timers/promises';
import { ulid } from 'ulidx';
import { vi } from 'vitest';
import { z } from 'zod';
import { auditEvents, turnRuns, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { writeManifest } from '@dorkos/shared/manifest';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import { hostRefOf } from '@dorkos/shared/space-computers';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import { encodeTurnStartFrame, parseTurnStartAnswer } from '@dorkos/shared/wire/turns';
import { createTestDb } from '@dorkos/test-utils/db';
import { turnStartOf } from '../../../services/core/hub-relay/__tests__/wire-turns-parts.js';
import {
  acceptLive,
  closeAllComputerConnections,
  computerConnection,
  relaySecretHash,
  setRemoteComputersExperiment,
  setRulesCopySigner,
} from '../../../services/core/hub-relay/index.js';
import { storeLinkedComputer } from '../../../services/core/hub-relay/computer-store.js';
import { HOME_CALLS } from '../../../services/core/hub-relay/relay-endpoint.js';
import { setWireToolsServer } from '../../../services/core/hub-relay/tools-receiver/index.js';
import { initAgentIdentityService } from '../../../services/core/agent-identity/agent-identity-service.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  type CapabilityHandlerContext,
} from '../../../services/core/capabilities/index.js';
import {
  computerOwnerOver,
  setComputerOwner,
} from '../../../services/core/computer-owner/computer-owner.js';
import { configManager, initConfigManager } from '../../../services/core/config-manager.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { marksOf } from '../../../services/core/turn-power/turn-levels.js';
import { pinnableKey } from '../../../services/core/session-relay/channel.js';
import { RELAY_HUB_COMPUTER_LINK } from '../../../services/core/session-relay/pin-store.js';
import { setAgentPathLookup } from '../../../services/mesh/agent-path-lookup.js';
import {
  AgentPauseService,
  agentPause,
  initAgentPause,
} from '../../../services/mesh/pause/agent-pause.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  getRunRecord,
  installRunRecord,
  startRunEffects,
  uninstallRunRecord,
} from '../../../services/runs/index.js';
import { setRecordPorts } from '../../../services/runs/records/index.js';
import {
  PlacementSync,
  agentMoves,
  spaceComputerStore,
} from '../../../services/space-computers/index.js';
import { wireAgentFacts, wireAgentHomes } from '../../agent-facts.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../../agent-tool-reach/background-call-reads.js';
import {
  BACKGROUND_TOOL_ACTION,
  countBackgroundCallsInto,
  turnLevelAtEnd,
} from '../../agent-tool-reach/background-calls.js';
import type { ServerRefs } from '../../server-refs.js';
import { startSpaceComputers } from '../../space-computers.js';
import { wireSpaceRecords } from '../../space-views.js';
import { createWireToolsServer } from '../../wire-tools/wire-tools-server.js';
import { chatStaysOnNow, runStartSources } from '../remote-hand-over.js';
import { Box } from './wire-box.js';

const ORIGIN = 'https://home.example.test';
const OWNER = 'acct_made_up_owner';
const hubKey = generateKeyPairSync('ed25519').privateKey;
const signer = { sign: (data: Uint8Array) => sign(null, data, hubKey), origin: ORIGIN };

/** Whether Node is still busy with a file: it names a file being closed `CloseReq`, not `FSReq…`. */
const isFileWork = (kind: string): boolean => kind.startsWith('FSReq') || kind === 'CloseReq';

/** One case's computers and agent: the agent is placed on `a`. */
export interface TwoComputers {
  readonly a: LinkedBox;
  readonly b: LinkedBox;
  readonly agentId: string;
}

/** A computer and its record on the home. */
export interface LinkedBox extends Box {
  hostId: string;
}

/** The home, for one suite. */
export class TestHome {
  /** The tool calls that ran on the home. */
  readonly toolsRun: string[] = [];
  /** The server's live references, as startup fills them in. */
  readonly refs = {} as ServerRefs;
  /** What each of those calls was decided at: its turn facts, and whether its turn read as marked. */
  readonly decidedAt: { facts?: CapabilityHandlerContext['sessionTurnFacts']; marked: boolean }[] =
    [];
  /** What the home's one tool does besides, for the chat and agent that called it. */
  onTool: ((chat: string, agentPath: string | undefined) => void) | undefined;
  private readonly boxes: LinkedBox[] = [];
  private readonly agents = new Map<string, string>();

  private constructor(
    readonly db: Db,
    private readonly folder: string
  ) {}

  /** Compose the home. Call it with Vitest's fake timers on. */
  static async start(): Promise<TestHome> {
    const folder = mkdtempSync(path.join(tmpdir(), 'dorkos-w18-home-'));
    const home = new TestHome(createTestDb(), folder);
    await home.compose();
    return home;
  }

  private async compose(): Promise<void> {
    const { db, folder } = this;
    initConfigManager(folder);
    configManager.set('remoteComputers', { enabled: true });
    setRemoteComputersExperiment(() => true);
    // The live home names no turns, rules copies or pauses until W20 turns them on; this one does.
    const turnsOn = REMOTE_COMPUTER_MIN_FEATURES;
    Object.assign(HOME_CALLS, { features: [...new Set([...HOME_CALLS.features, ...turnsOn])] });
    setRulesCopySigner(signer.sign);
    setChatTurnRecordDb(db);
    const log = new AuditLog(db);
    log.observe(countBackgroundCallsInto());
    initAuditTrail({
      log,
      accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    const known = () => [...this.agents].map(([id, projectPath]) => ({ id, projectPath }));
    const idAt = (dir: string) => known().find((one) => one.projectPath === dir)?.id;
    // Mesh's few reads, over the agents this suite made.
    const mesh = {
      listWithPaths: known,
      getProjectPath: (id: string) => this.agents.get(id),
      getByPath: (dir: string) => (idAt(dir) ? { id: idAt(dir) } : undefined),
      get: (id: string) => (this.agents.has(id) ? { id, runtime: 'claude-code' } : undefined),
    };
    const { refs } = this;
    Object.assign(refs, { meshCore: mesh });
    setAgentPathLookup({ getByPath: mesh.getByPath } as never);
    wireAgentHomes(refs, db, folder);
    wireAgentFacts();
    initAgentPause(
      new AgentPauseService({
        db,
        turnStops: {
          recordStopRequest: () => undefined,
          pauseOnComputer: async () => undefined,
          resumeOnComputer: () => undefined,
          runRecord: getRunRecord,
        },
      } as never)
    );
    await startSpaceComputers({ db, dorkHome: folder, role: 'computer' });
    installRunRecord(db, {
      epoch: 'home-boot',
      ownerHolds: () => true,
      agentHome: () => (id) => this.agents.get(id),
      onResumed: (listener) => agentPause()?.onResumed(listener) ?? (() => {}),
      turnLevelAtEnd,
      ...runStartSources(db, refs),
      handlers: { staysOn: chatStaysOnNow },
    });
    wireSpaceRecords(db);
    setRecordPorts({
      agentOf: (id: string) => ({ name: 'Prober', path: this.agents.get(id) ?? '' }),
      outsider: () => {},
    } as never);
    this.serveTools(mesh);
    startRunEffects();
  }

  /** The home's tools server, with one made-up read. */
  private serveTools(mesh: object): void {
    const { db } = this;
    const probe = defineCapability({
      id: 'probe.read',
      title: 'Probe read',
      description: 'Reads the named thing.',
      tier: 'observe',
      area: null,
      input: z.object({ name: z.string() }),
      output: z.object({ done: z.string() }),
      surfaces: { mcp: { toolName: 'probe_read', servers: ['in-session'] } },
      invoke: async (_deps, input, context) => {
        const { name } = input as { name: string };
        this.toolsRun.push(name);
        const marks = marksOf(context?.sessionId, context?.identity?.agentPath);
        this.decidedAt.push({ facts: context?.sessionTurnFacts, marked: marks.outsider === true });
        this.onTool?.(context!.sessionId!, context?.identity?.agentPath);
        return { done: name };
      },
    });
    const registry = composeRegistry([{ name: 'probe', capabilities: [probe] }], {
      logger: noopLogger,
    });
    const approvals = new ApprovalService(db);
    initCapabilityTierGate({ approvals });
    setComputerOwner(computerOwnerOver(() => OWNER));
    setBackgroundCalls(
      createBackgroundCalls({ db, homeOf: (id: string) => this.agents.get(id) } as never)
    );
    setWireToolsServer(
      createWireToolsServer({
        db,
        registry: () => registry,
        meshCore: () => mesh as never,
        approvals,
      })
    );
  }

  /**
   * Two computers up and linked, and a new agent placed on the first, whose lease it holds.
   * With `realTaker` the first takes turns with the real turn taker.
   */
  async twoComputers(realTaker = false): Promise<TwoComputers> {
    const a = await this.link('Garage box', realTaker);
    const b = await this.link('Rented box');
    const agentId = ulid();
    const agentPath = mkdtempSync(path.join(this.folder, 'agent-'));
    await writeManifest(agentPath, {
      id: agentId,
      name: 'prober',
      description: 'Made up for a test.',
      runtime: 'claude-code',
      capabilities: [],
      behavior: { responseMode: 'always' },
      budget: { maxHopsPerMessage: 5, maxCallsPerHour: 100 },
      registeredAt: new Date().toISOString(),
      registeredBy: 'test',
      personaEnabled: false,
      enabledToolGroups: {},
    } as unknown as AgentManifest);
    this.agents.set(agentId, agentPath);
    await initAgentIdentityService(this.db).mint({ agentPath, displayName: 'Prober' });
    new PlacementSync(this.db).place(agentId, a.hostId, new Date().toISOString());
    a.up();
    b.up();
    // Two statuses: the first is answered with the lease and brings the agent's facts.
    await this.pass(65_000);
    return { a, b, agentId };
  }

  private async link(name: string, realTaker = false): Promise<LinkedBox> {
    const box = new Box(
      (one) => ({
        ...RELAY_HUB_COMPUTER_LINK,
        role: 'agent-computer',
        computerId: one.channelId,
        hubOrigin: ORIGIN,
        hubKey: pinnableKey(hubKey),
        relaySecret: one.secret,
        pinnedAt: new Date().toISOString(),
        computerName: name,
        level: 'chat',
        paused: false,
      }),
      (_one, socket) => acceptLive(socket, linked, signer),
      realTaker
    ) as LinkedBox;
    box.hostId = spaceComputerStore()!.createLinked({
      channelComputerId: box.channelId,
      name,
      kind: 'added',
      cloudComputerId: null,
      linkedBy: OWNER,
      made: 'linked',
    }).id;
    const { record: linked } = await storeLinkedComputer(
      {
        computerId: box.channelId,
        secretHash: relaySecretHash(box.secret),
        computerKey: pinnableKey(box.key),
        computerName: name,
        role: 'agent-computer',
        linkedVia: 'https',
        hostId: hostRefOf(box.hostId),
      },
      this.folder
    );
    this.boxes.push(box);
    return box;
  }

  /** Let `ms` pass, a second at a time, delivering what is in flight. */
  async pass(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 1_000) {
      vi.advanceTimersByTime(Math.min(left, 1_000));
      await this.settle();
      this.oneRunnerEach();
    }
  }

  /** Let time pass until `done`, at most `ms`; how long it took. */
  async until(done: () => boolean, ms: number): Promise<number> {
    const from = performance.now();
    while (!done()) {
      if (performance.now() - from >= ms) throw new Error(`Not within ${ms} ms; ${this.waits()}`);
      await this.pass(1_000);
    }
    return performance.now() - from;
  }

  /** What each run not over yet waits for, for a case that ran out of time. */
  private waits(): string {
    const rows = this.db.select().from(turnRuns).all();
    const open = rows.filter((run) => run.endedAt === null && run.status !== 'cancelled');
    return JSON.stringify(open.map(({ status, waitReason }) => ({ status, waitReason })));
  }

  /** Deliver every frame in flight, and wait for the files it made anyone read or write. */
  async settle(): Promise<void> {
    for (let quiet = 0; quiet < 4;) {
      const moved = this.boxes.map((box) => box.pump()).some(Boolean);
      await realTick();
      const files = process.getActiveResourcesInfo().some(isFileWork);
      quiet = moved || files ? 0 : quiet + 1;
    }
  }

  /** Wait for a call a computer made to be answered. */
  async answer<T>(call: Promise<T>): Promise<T> {
    await this.settle();
    return call;
  }

  /** No agent's lease is ever held on two computers (§9). */
  private oneRunnerEach(): void {
    for (const agentId of this.agents.keys()) {
      const holders = this.boxes.filter((box) => box.leases.holds(agentId));
      if (holders.length > 1) throw new Error('Two computers hold one agent’s runner lease');
    }
  }

  /** A person's message to the agent, in `chat` or a new one; `over` changes its start. */
  say(
    agentId: string,
    content: string,
    chat: string = randomUUID(),
    over: Partial<TurnStartRequest> = {}
  ) {
    const { runId } = getRunRecord()!.port.start({
      sessionId: chat,
      agentId,
      content,
      origin: { kind: 'interactive' },
      tier: 'owner',
      ...over,
    });
    return { runId, chat, agentId };
  }

  /** The agent's folder on the home. */
  homeOf(agentId: string): string {
    return this.agents.get(agentId)!;
  }

  /** The run as the home keeps it. */
  run(runId: string) {
    return getRunRecord()!.store.get(runId)!;
  }

  /** A turn that runs on `box` from start to end, leaving `background` going if named. */
  async turn(
    box: LinkedBox,
    agentId: string,
    options: { chat?: string; background?: string } = {}
  ) {
    const said = this.say(agentId, 'Tidy the workshop.', options.chat);
    await this.begin(box, said);
    if (options.background) {
      await this.answer(box.background(said, options.background));
    }
    await this.answer(box.fact({ kind: 'ended', runId: said.runId, ending: 'completed' } as never));
    await this.settle();
    return said;
  }

  /** Wait for `box` to take a run, and have it report the turn under way. */
  async begin(box: LinkedBox, said: { runId: string; chat: string; agentId: string }) {
    await this.until(() => box.ran(said.runId), 60_000);
    const { runId, chat: sessionId, agentId } = said;
    const started = { kind: 'started', runId, sessionId, runtime: 'claude-code', agentId };
    await this.answer(box.fact({ ...started, runtimeTurnRef: 1, openedBy: 'caller' } as never));
    await this.answer(box.fact({ kind: 'delivered', runId } as never));
  }

  /** A person moves the agent to `box`. */
  move(agentId: string, box: LinkedBox) {
    return agentMoves()!.ask({ agentId, hostId: box.hostId });
  }

  /** Where the agent runs, and the phase of its open move. */
  where(agentId: string) {
    const { hostId, move } = agentMoves()!.where(agentId);
    return { hostId, phase: move?.phase };
  }

  /** Send a computer a start for the agent past every check of the home's; its answer. */
  async rawStart(box: LinkedBox, agentId: string) {
    const start = turnStartOf(ulid());
    const request = { ...start, run: { ...start.run, agentId } };
    return this.answer(
      computerConnection(box.channelId)!.sendControl(
        ['turn.start', 'turn.start.run'],
        (id) => encodeTurnStartFrame(id, request),
        parseTurnStartAnswer
      )
    );
  }

  /** How many starts the computer refused for want of the lease its status named. */
  faults(box: LinkedBox): number {
    const event = spaceComputerStore()!
      .get(box.hostId)!
      .events.find((one) => one.code === 'no-runner-lease');
    return event?.count ?? 0;
  }

  /** Each audit row about a run, by its action, with its reason. */
  audited(runId: string): { action: string; reason: string | null }[] {
    return this.db
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.targetId === runId)
      .map(({ action, reason }) => ({ action, reason }));
  }

  /** Where each logged call of a run's helpers came from. */
  helperRows(runId: string): unknown[] {
    return this.db
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.action === BACKGROUND_TOOL_ACTION)
      .map((row) => JSON.parse(row.source) as { turnId?: string })
      .filter((source) => source.turnId === runId);
  }

  /** Switch off a finished case's computers, so the next one doesn't carry them. */
  retire(): void {
    for (const box of this.boxes.splice(0)) box.close();
  }

  /** Stop the home and its computers. */
  stop(): void {
    this.retire();
    closeAllComputerConnections();
    uninstallRunRecord();
    setWireToolsServer(undefined);
    setChatTurnRecordDb(undefined);
    setAgentPathLookup(undefined);
    rmSync(this.folder, { recursive: true, force: true });
  }
}
