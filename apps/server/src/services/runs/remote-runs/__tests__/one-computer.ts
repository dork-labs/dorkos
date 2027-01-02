/**
 * A home's run record with a person's message to an agent on one other
 * computer (step W20): the real hand-over, outbox, remote queue, leases and
 * status handler. The computer is what a case says it is.
 */
import type { Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import type {
  RemoteStart,
  RemoteStartOutcome,
} from '../../../core/hub-relay/remote-face/remote-face.js';
import { remoteHandTo, type RemoteStartDeps } from '../../effects/handlers/start-remote.js';
import type { StartTurnDeps } from '../../effects/handlers/start-turn.js';
import { createRunRecord, type RunRecord } from '../../index.js';
import { ChatComputerBindings } from '../chat-bindings.js';
import { RemoteChatQueue } from '../remote-chat-queue.js';
import { RemoteLeases } from '../remote-lease.js';
import { applyRemoteStatus } from '../status-handler.js';

export const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
export const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const WORDS = 'Read the tide table.';
/** The computer took the start. */
export const TAKEN: RemoteStartOutcome = { kind: 'answered', answer: { accepted: true } };

/** The home, its one other computer, and one message. */
export class OneComputer {
  readonly db: Db = createTestDb();
  readonly chat = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
  readonly runId: string;
  record!: RunRecord;
  leases!: RemoteLeases;
  readonly queue = new RemoteChatQueue(this.db);
  /** The home's clock. */
  now = Date.parse('2026-12-29T09:00:00.000Z');
  /** How many starts left the home. */
  sent = 0;
  /** The computer's boot. */
  bootId = BOOT;
  /** Whether the computer is there. */
  present = true;
  /** The computer its agent is placed on, when the chat is bound to this one. */
  agentOn = HOST;
  /** Building a start's blocks, on the home. */
  build = async (): Promise<void> => {};
  /** The computer's answer to each start. */
  answer = async (): Promise<RemoteStartOutcome> => TAKEN;
  private epoch = '';
  private bootAt = 0;

  constructor() {
    this.boot('home-boot');
    this.runId = this.record.port.start({
      sessionId: this.chat,
      agentId: AGENT,
      content: WORDS,
      origin: { kind: 'interactive' },
      tier: 'owner',
    }).runId;
  }

  /** The home's process starts: nothing of the last one's memory is left. */
  boot(epoch: string): void {
    this.epoch = epoch;
    this.bootAt = this.now;
    this.leases = new RemoteLeases(() => this.now - this.bootAt);
    this.record = createRunRecord(this.db, {
      epoch,
      ownerHolds: () => true,
      now: () => this.now,
      remote: this.remote(),
    });
  }

  /** The run as it is now. */
  run() {
    return this.record.store.get(this.runId)!;
  }

  /** The next hand-over, as the outbox's worker makes it; `undefined` when none is due. */
  async handOver() {
    const { effects, store, starts } = this.record;
    const effect = effects.leaseNext(this.epoch, 60_000);
    if (!effect) return undefined;
    const deps = { runs: store, starts, remote: this.remote() } as unknown as StartTurnDeps;
    const request: TurnStartRequest = {
      runId: this.runId,
      attempt: 1,
      sessionId: this.chat,
      agentId: AGENT,
      content: WORDS,
      origin: { kind: 'interactive' },
      wireOrigin: 'chat',
      tier: 'owner',
    };
    const answer = await remoteHandTo(deps, effect, { now: () => this.now } as never, request);
    if (answer?.kind === 'wait') {
      effects.release({ id: effect.id, owner: this.epoch }, answer.retryAt, answer.outcome);
    }
    return answer;
  }

  /** The computer's status names no run. */
  status(): void {
    const status = { bootId: this.bootId, held: [], owed: [], owedMore: false };
    const deps = { runs: this.record.store, leases: this.leases, release: () => {} };
    applyRemoteStatus(deps, HOST, status);
  }

  /** Time passes on the home. */
  pass(ms: number): void {
    this.now += ms;
  }

  close(): void {
    this.db.$client.close();
  }

  private remote(): RemoteStartDeps {
    const bindings = new ChatComputerBindings(this.db);
    const start = async ({ onLeaving }: RemoteStart) => {
      await this.build();
      onLeaving?.();
      this.sent++;
      return this.answer();
    };
    return {
      placementOf: () => ({ computerId: 'c1', hostId: this.agentOn, moving: false }),
      bindingOf: (sessionId: string) =>
        bindings.get(sessionId) ?? (this.agentOn === HOST ? undefined : { hostId: HOST }),
      boundHere: () => false,
      computerOfHost: () => 'c1',
      agentOfChat: () => undefined,
      bindings,
      agentOfStart: (_request: unknown, agentId: string) => ({ agentId, path: '/a', onChat: true }),
      saveFirstStart: () => true,
      refusalOf: () => null,
      runtimeTypeOf: () => 'claude-code',
      homeOnComputer: () => '/computer/agents/tide',
      stateOf: () => ({
        present: this.present,
        agreed: [...REMOTE_COMPUTER_MIN_FEATURES],
        bootId: this.bootId,
        outboxFull: false,
      }),
      faceFor: () => ({ start, release: () => {} }),
      startOf: (_run: unknown, request: TurnStartRequest) => ({ request }),
      leases: this.leases,
      queue: this.queue,
      sendLateStop: async () => {},
      leaseNamed: () => true,
      noteNoLease: () => {},
    } as unknown as RemoteStartDeps;
  }
}
