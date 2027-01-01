/**
 * Manners: how a beat's raise reaches its reader (spec `heartbeats` §9, the
 * PR 3 items).
 *
 * - **Rungs** (§9.1). `room` posts now, as the agent, unless it reaches a
 *   person directly (a DM room, or a named person): then it waits for their
 *   hours like a `dm`. A refused room post becomes a held `dm` to the manager.
 *   `dm` is the agent's in-app DM; `note` goes as `relay_notify_user` does.
 *   The *raise* rung `report` joins the report queue (§9.3); the *delivery*
 *   rung `report` on a held row is a chat message to another agent.
 * - **Raise once, away, de-duplication** (§9.2): a raise to a person meets
 *   `raise-manners.ts` first, and may be moved to the report or dropped as
 *   already raised, each recorded (stepping up past an away person: DOR-2743).
 * - **Agents have no quiet hours.** A raise whose reader is an agent (any rung
 *   but `room` and `report`) becomes a `report`-kind chat message to it at
 *   once, held as a row due now so a failed send is retried like any other.
 * - **Hours** (§9.2). A message to a person outside their hours, or while they
 *   are away, waits for their next start unless `urgent` (P6, recorded with its
 *   text). Per person across agents and rungs, at most
 *   {@link URGENT_PER_PERSON_PER_HOUR} urgent raises reach them in an hour
 *   (`urgent-ceiling.ts`); the rest wait for the first moment one fits.
 * - **Batching per agent.** A person's due raises from one agent go as one
 *   message, one per agent. A raise re-sent while held replaces the same raise
 *   to the same reader on the same rung and room.
 * - **Open raises** are delivered to people and not yet resolved, for 14 days;
 *   every beat prompt lists them (§7.2, `raises/raise-store.ts`).
 * - **Marks** (spec `fewer-asks` §8.2.1). A held `room` or `note` row from a
 *   beat that read outside words is judged again when it sends.
 * - **Delivery** runs on a one-minute tick, only while heartbeats are on. A
 *   failed delivery is retried at 1, 5, 15 and 60 minutes, then dropped with a
 *   record line; a final refusal is dropped at once. At-least-once: a crash
 *   after a send and before its close can send it again after a restart.
 *
 * @module services/heartbeats/outbox
 */
import { randomUUID } from 'node:crypto';
import type { EndBeatRaise } from '@dorkos/shared/heartbeat-schemas';
import type { HeartbeatOutboxRow } from '@dorkos/db';
import type { BeatAgent, BeatOutboxPort } from './beat-runner.js';
import { systemClock, type BeatClock } from './beat-scheduler.js';
import type { HeartbeatStore, NewOutboxRow } from './heartbeat-store.js';
import { recordHeartbeatEvent } from './record.js';
import type { OpenRaise } from './beat-prompt.js';
import { HOUR_MS, URGENT_PER_PERSON_PER_HOUR, urgentDeliveryTime } from './urgent-ceiling.js';
import { recordRoute, routeRaise, type MannersDeps } from './raises/raise-manners.js';
import {
  OPEN_RAISE_MAX_MS,
  REPORT_KEY_PREFIX,
  type NewReportItem,
  type RaiseStore,
} from './raises/raise-store.js';
import { settleReports } from './raises/report-delivery.js';
import { deliveryTime, raiseKey, type PersonPresence } from './raises/delivery-time.js';
import type {
  DeliverNote,
  DeliveryResult,
  PostToRoom,
  SendToAgent,
} from './raises/delivery-ways.js';

export { deliveryTime, raiseKey, type PersonPresence };

export { URGENT_PER_PERSON_PER_HOUR };

/** How often held raises are checked. */
export const OUTBOX_TICK_MS = 60_000;

/** What separates batched raises in one message. */
const BATCH_SEPARATOR = '\n\n';

/** When a failed delivery is tried again, by attempt; the next failure drops it. */
export const DELIVERY_BACKOFF_MS = [1, 5, 15, 60].map((minutes) => minutes * 60_000);

export type { DeliveryResult };

/** What the outbox is built from. */
export interface OutboxDeps extends Pick<MannersDeps, 'personAbove'> {
  /** The heartbeat tables. */
  store: HeartbeatStore;
  /** The report queue and open raises. */
  raises: RaiseStore;
  /** Who a raise with no `to` goes to: the agent's manager (§4.1). */
  managerOf(agentId: string): string;
  /** The first person up the agent's chain. */
  chainPersonOf(agentId: string): string;
  /** Whether an account id names an agent (else it is a person). */
  isAgent(accountId: string): boolean;
  /** A person's hours and away state. */
  presenceOf(personAccountId: string): PersonPresence;
  /** Whether a post in this room reaches a person directly: a DM, or a person named. */
  roomReachesPerson(roomId: string, text: string): boolean;
  /** Post in a room now, as the agent (`raises/delivery-ways.ts`). */
  postToRoom: PostToRoom;
  /** The agent's in-app DM with the person. */
  deliverDm: DeliverNote;
  /** `relay_notify_user`'s way: a bound chat, else the in-app DM. */
  deliverNote: DeliverNote;
  /** A `report`-kind chat message to another agent (`raises/delivery-ways.ts`). */
  sendToAgent: SendToAgent;
  /** An agent by id, for delivering held rows after a restart. */
  agentOf(agentId: string): BeatAgent | undefined;
  /** `heartbeats.enabled`: off delivers nothing and arms nothing. */
  enabled(): boolean;
  /** The clock. */
  clock?: BeatClock;
  /** Mints ids. */
  mintId?(): string;
}

/** What one beat hands the outbox. */
interface Handover {
  agent: BeatAgent;
  beatId: string;
  chatSessionId: string;
}

/** The outbox. */
export class BeatOutbox implements BeatOutboxPort {
  private readonly clock: BeatClock;
  private tickHandle: unknown;
  private ticking: Promise<void> | null = null;
  private tickAgain = false;
  /** Rows sent by this process, so a resend after a failed close never repeats one. */
  private readonly sent = new Set<string>();
  /** The beat chat a held report to an agent is sent from, by row. */
  private readonly reportChats = new Map<string, string>();

  /**
   * Build the outbox.
   *
   * @param deps - What it is built from.
   */
  constructor(private readonly deps: OutboxDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** Start the one-minute tick. */
  start(): void {
    if (this.tickHandle !== undefined) return;
    this.arm();
  }

  /**
   * Arm the next tick. A tick re-arms only while its own timer is still the
   * current one: stopped and started again mid-tick, the new start owns the
   * chain, and the old tick ends it.
   */
  private arm(): void {
    const handle = this.clock.setTimeout(() => {
      void this.tick().finally(() => {
        if (this.tickHandle === handle) this.arm();
      });
    }, OUTBOX_TICK_MS);
    this.tickHandle = handle;
  }

  /** Stop the tick. Held rows stay held. */
  stop(): void {
    if (this.tickHandle !== undefined) this.clock.clearTimeout(this.tickHandle);
    this.tickHandle = undefined;
  }

  /** Whether the tick is armed. */
  get running(): boolean {
    return this.tickHandle !== undefined;
  }

  /**
   * Take a beat's raises: post the room ones, send the agent ones, and queue the
   * person ones for their hours. Anything already due goes out before this
   * resolves.
   *
   * @param input - The agent, its beat, the beat chat and the raises.
   */
  async accept(input: Handover & { raises: readonly EndBeatRaise[] }): Promise<number> {
    // A person may have answered since: their raise is no longer open.
    this.deps.raises.closeAnswered(input.agent.id);
    let taken = 0;
    for (const raise of input.raises) {
      this.acceptOne(input, raise);
      taken += 1;
    }
    await this.tick();
    return taken;
  }

  /** One raise: the room rung now, everything else through a held row. */
  private acceptOne(handover: Handover, raise: EndBeatRaise): void {
    const { agent } = handover;
    if (raise.rung === 'room' && raise.roomId) {
      this.acceptRoom(handover, raise, raise.roomId);
      return;
    }
    const to = raise.to ?? this.deps.managerOf(agent.id);
    if (raise.rung === 'report') {
      this.queueForReport(handover, raise, to);
      return;
    }
    if (this.deps.isAgent(to)) {
      // Due at once; held as a row so a failed send is retried, not lost.
      this.hold(handover, raise, to, 'report', null);
      return;
    }
    const route = this.route(agent, raise, to, false);
    if (route.kind === 'still-open') this.queueStillOpen(handover, raise);
    if (route.kind !== 'deliver') return;
    this.hold(handover, raise, route.to, raise.rung === 'note' ? 'note' : 'dm', null);
  }

  /** Where a raise to a person goes (`raise-manners.ts`), with its record line. */
  private route(agent: BeatAgent, raise: EndBeatRaise, to: string, forReport: boolean) {
    const route = routeRaise(
      { ...this.deps, presenceOf: (id) => this.deps.presenceOf(id) },
      { agentId: agent.id, raise, key: raiseKey(raise), to, forReport, now: this.clock.now() }
    );
    recordRoute(agent, route, (id) => this.deps.agentOf(id)?.name ?? 'another agent');
    return route;
  }

  /** A `report` raise: into the agent's next report, unless already raised. */
  private queueForReport(handover: Handover, raise: EndBeatRaise, to: string): void {
    const { agent } = handover;
    if (!this.deps.isAgent(to)) {
      const route = this.route(agent, raise, to, true);
      if (route.kind === 'duplicate') return;
      if (route.kind === 'still-open') return this.queueStillOpen(handover, raise);
    }
    this.queueLine(handover, raise, 'raise', raise.to ? to : null);
    recordHeartbeatEvent({
      action: 'heartbeat.raised',
      agent,
      actAsAgent: true,
      summary: 'Saved for its next report.',
    });
  }

  /** A raise still open from before: its next report says so instead. */
  private queueStillOpen(handover: Handover, raise: EndBeatRaise): void {
    this.queueLine(handover, { ...raise, text: `Still open: ${raise.text}` }, 'still-open', null);
  }

  /** Add one line to the agent's report queue. */
  private queueLine(
    handover: Handover,
    raise: EndBeatRaise,
    kind: NewReportItem['kind'],
    toAccount: string | null
  ): void {
    this.deps.raises.queueItem(
      (this.deps.mintId ?? randomUUID)(),
      {
        agentId: handover.agent.id,
        kind,
        text: raise.text,
        key: raiseKey(raise),
        about: raise.about ? JSON.stringify(raise.about) : null,
        beatId: handover.beatId,
        toAccount,
      },
      new Date(this.clock.now()).toISOString()
    );
  }

  /**
   * A room raise: now, unless it reaches a person directly outside their
   * hours, or it is urgent and their hour's share is spent.
   */
  private acceptRoom(handover: Handover, raise: EndBeatRaise, roomId: string): void {
    const { agent } = handover;
    const person = this.deps.chainPersonOf(agent.id);
    const now = this.clock.now();
    const waits =
      raise.urgent === true
        ? this.urgentTime(person, now) > now
        : this.deps.roomReachesPerson(roomId, raise.text) &&
          deliveryTime(this.deps.presenceOf(person), now) > now;
    if (waits) {
      this.hold(handover, raise, person, 'room', roomId);
      return;
    }
    const marked = this.deps.store.beatsMark([handover.beatId]) !== 'clean';
    const posted = this.deps.postToRoom(agent, roomId, raise.text, handover.chatSessionId, marked);
    this.recordNow(
      agent,
      posted,
      'Posted a raise in a room.',
      raise.urgent ? raise.text : undefined
    );
    if (posted.ok) {
      const at = new Date(now).toISOString();
      this.deps.store.insertDelivered(
        {
          ...this.rowFields(handover, raise, at),
          id: (this.deps.mintId ?? randomUUID)(),
          agentId: agent.id,
          toAccount: person,
          rung: 'room',
          key: raiseKey(raise),
          roomId,
          createdAt: at,
        },
        at,
        posted.entryId
      );
      return;
    }
    // Refused for a mark: never moved to a DM, where a later reader would take it as clean.
    if (posted.final) return;
    // Refused: what it wanted to say reaches its manager instead, in their hours.
    const manager = this.deps.managerOf(agent.id);
    const fallback = this.deps.isAgent(manager) ? person : manager;
    this.hold(handover, { ...raise, urgent: false }, fallback, 'dm', null, posted.reason);
  }

  /** Queue a raise to a person: now if it may go now, else at the start of their hours. */
  private hold(
    handover: Handover,
    raise: EndBeatRaise,
    to: string,
    rung: NewOutboxRow['rung'],
    roomId: string | null,
    fallbackReason?: string
  ): void {
    const { agent } = handover;
    const now = this.clock.now();
    const urgent = raise.urgent === true;
    const key = raiseKey(raise);
    const earlier = this.deps.store.findHeld({
      agentId: agent.id,
      toAccount: to,
      key,
      rung,
      roomId,
    });
    const { deliverAfter, ceiling } = this.timeFor(to, rung, urgent, now, earlier?.id);
    const row = this.rowFields(handover, raise, new Date(deliverAfter).toISOString());
    const id = earlier?.id ?? (this.deps.mintId ?? randomUUID)();
    if (earlier) this.deps.store.refreshHeld(id, row);
    else {
      this.deps.store.insertOutbox({
        ...row,
        id,
        agentId: agent.id,
        toAccount: to,
        rung,
        key,
        roomId,
        state: 'held',
        createdAt: new Date(now).toISOString(),
      });
    }
    if (rung === 'report') this.reportChats.set(id, handover.chatSessionId);
    this.recordHeld(agent, {
      urgent,
      ceiling,
      deliverAfter,
      now,
      text: raise.text,
      fallbackReason,
    });
  }

  /** The fields a raise's row carries, whatever its rung. */
  private rowFields(handover: Handover, raise: EndBeatRaise, deliverAfter: string) {
    return {
      text: raise.text,
      urgent: raise.urgent === true ? 1 : 0,
      deliverAfter,
      about: raise.about ? JSON.stringify(raise.about) : null,
      beatId: handover.beatId,
    };
  }

  /** When a held raise may go: at once to an agent, else by urgency or hours. */
  private timeFor(
    to: string,
    rung: NewOutboxRow['rung'],
    urgent: boolean,
    now: number,
    replacing?: string
  ): { deliverAfter: number; ceiling: boolean } {
    if (rung === 'report') return { deliverAfter: now, ceiling: false };
    if (!urgent)
      return { deliverAfter: deliveryTime(this.deps.presenceOf(to), now), ceiling: false };
    const deliverAfter = this.urgentTime(to, now, replacing);
    return { deliverAfter, ceiling: deliverAfter > now };
  }

  /** When an urgent message to a person may go: now, unless their hour's share is spent. */
  private urgentTime(to: string, now: number, replacing?: string): number {
    const since = new Date(now - HOUR_MS).toISOString();
    return urgentDeliveryTime(this.deps.store.urgentMoments(to, since, replacing), now);
  }

  /** The record line for a raise that was queued. */
  private recordHeld(
    agent: BeatAgent,
    held: {
      urgent: boolean;
      ceiling: boolean;
      deliverAfter: number;
      now: number;
      text: string;
      fallbackReason?: string;
    }
  ): void {
    if (held.urgent && !held.ceiling) {
      recordHeartbeatEvent({
        action: 'heartbeat.raised',
        agent,
        actAsAgent: true,
        summary: 'Raised something urgent.',
        reason: held.text,
      });
      return;
    }
    if (held.deliverAfter <= held.now && !held.fallbackReason) return;
    const when = new Date(held.deliverAfter).toISOString();
    recordHeartbeatEvent({
      action: 'heartbeat.held',
      agent,
      actAsAgent: true,
      summary: held.ceiling
        ? `Held an urgent message until ${when}: this person had six urgent messages this hour.`
        : held.fallbackReason
          ? 'A room refused its post, so it went to its manager instead.'
          : `Held a message for ${when}, the start of their hours.`,
      reason: held.ceiling ? 'ceiling' : held.fallbackReason,
    });
  }

  /**
   * Close earlier raises the agent says are settled: held, delivered and still
   * open, or waiting in its report queue.
   *
   * @param agentId - The agent.
   * @param keys - The raise keys.
   */
  resolve(agentId: string, keys: readonly string[]): void {
    const at = new Date(this.clock.now()).toISOString();
    this.deps.store.resolveRaises(agentId, keys, at);
    this.deps.raises.resolveKeys(agentId, keys, at);
  }

  /**
   * The raises an agent is still waiting on, for its beat prompt (§7.2): read
   * from the raise store, the one place that says what is open, once any its
   * reader answered since the last look are closed.
   *
   * @param agentId - The agent.
   */
  openRaises(agentId: string): OpenRaise[] {
    this.deps.raises.closeAnswered(agentId);
    const since = new Date(this.clock.now() - OPEN_RAISE_MAX_MS).toISOString();
    return this.deps.raises.openRaises(agentId, since);
  }

  /**
   * The runner's own raise when an agent's beats keep failing (§7.5): once, to
   * its chain person, not urgent, with the error.
   *
   * @param agent - The agent.
   * @param beatId - The beat that tipped it over.
   * @param error - What the last failed turn said, when known.
   */
  async raiseFailing(agent: BeatAgent, beatId: string, error?: string): Promise<void> {
    await this.accept({
      agent,
      beatId,
      chatSessionId: '',
      raises: [
        {
          text: `${agent.name}'s beats are failing: ${error ?? 'its last three beat turns ended with an error.'}`,
          to: this.deps.chainPersonOf(agent.id),
          rung: 'dm',
          urgent: false,
          key: `beat-failing:${agent.id}`,
        },
      ],
    });
  }

  /**
   * Deliver a report (§9.3) as a held row like any message: to a person, their
   * in-app DM at the start of their hours; to an agent, a `report`-kind chat
   * message due at once. Either way a failed delivery is retried, and dropped
   * after the last try. Never de-duplicated or moved: a report is not a raise.
   * Its lines are cleared only once it arrives, and go back in the queue if it
   * is dropped (`raises/report-delivery.ts`).
   *
   * @param input - The agent, its report beat, the beat chat, the reader, the
   *   words and the queued lines it carries.
   * @returns Whether it was handed over.
   */
  async deliverReport(
    input: Handover & { to: string; text: string; lineIds: string[] }
  ): Promise<void> {
    const { agent, to, text } = input;
    const now = this.clock.now();
    const toAgent = this.deps.isAgent(to);
    const deliverAfter = toAgent ? now : deliveryTime(this.deps.presenceOf(to), now);
    const rowId = (this.deps.mintId ?? randomUUID)();
    this.deps.store.insertOutbox({
      id: rowId,
      agentId: agent.id,
      beatId: input.beatId,
      toAccount: to,
      rung: toAgent ? 'report' : 'dm',
      text,
      key: `${REPORT_KEY_PREFIX}${input.beatId}`,
      about: null,
      urgent: 0,
      roomId: null,
      deliverAfter: new Date(deliverAfter).toISOString(),
      state: 'held',
      createdAt: new Date(now).toISOString(),
    });
    if (toAgent) this.reportChats.set(rowId, input.chatSessionId);
    this.deps.raises.linkToReport(input.lineIds, rowId);
    if (deliverAfter > now)
      this.recordHeld(agent, { urgent: false, ceiling: false, deliverAfter, now, text });
    // The report is handed over; a delivery that throws is retried by the tick, never resent here.
    await this.tick().catch(() => undefined);
  }

  /**
   * Deliver every held raise that has come due, batched per agent and reader.
   * One that arrives mid-tick goes out in a second pass before this resolves.
   */
  tick(): Promise<void> {
    if (!this.deps.enabled()) return Promise.resolve();
    if (this.ticking) {
      this.tickAgain = true;
      return this.ticking;
    }
    this.ticking = (async () => {
      do {
        this.tickAgain = false;
        await this.deliverDue();
      } while (this.tickAgain);
    })().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  /** The tick's body. */
  private async deliverDue(): Promise<void> {
    const now = this.clock.now();
    this.deps.raises.closeAnswered();
    this.deps.raises.expireOpen(new Date(now - OPEN_RAISE_MAX_MS).toISOString());
    const groups = new Map<string, HeartbeatOutboxRow[]>();
    for (const row of this.deps.store.dueOutbox(new Date(now).toISOString())) {
      // Hours may have moved since the row was held (a new away, a new zone).
      // An agent keeps none.
      if (!row.urgent && row.rung !== 'report') {
        const when = deliveryTime(this.deps.presenceOf(row.toAccount), now);
        if (when > now) {
          this.deps.store.rescheduleOutbox(row.id, new Date(when).toISOString());
          continue;
        }
      }
      const groupKey = [row.agentId, row.toAccount, row.rung, row.roomId ?? ''].join('\u0000');
      groups.set(groupKey, [...(groups.get(groupKey) ?? []), row]);
    }
    for (const rows of groups.values()) await this.deliverGroup(rows, now);
  }

  /** Deliver one agent's due rows to one reader as one message. */
  private async deliverGroup(rows: HeartbeatOutboxRow[], now: number): Promise<void> {
    const first = rows[0]!;
    const at = new Date(now).toISOString();
    const ids = rows.map((row) => row.id);
    const agent = this.deps.agentOf(first.agentId);
    if (!agent) {
      this.deps.store.closeOutbox(ids, 'dropped', at);
      settleReports(this.deps, rows, false, at);
      return;
    }
    const unsent = rows.filter((row) => !this.sent.has(row.id));
    const result: DeliveryResult =
      unsent.length === 0 ? { ok: true } : await this.send(agent, first, unsent);
    if (result.ok) {
      for (const id of ids) {
        this.sent.add(id);
        this.reportChats.delete(id);
      }
      this.deps.store.closeOutbox(ids, 'delivered', at, result.entryId);
      settleReports(this.deps, rows, true, at);
      recordHeartbeatEvent({
        action: 'heartbeat.delivered',
        agent,
        actAsAgent: true,
        summary:
          rows.length === 1
            ? 'Delivered one message.'
            : `Delivered ${rows.length} raises as one message.`,
      });
      return;
    }
    this.retryOrDrop(agent, rows, now, result.reason, result.final);
  }

  /** Send rows by their rung. Never throws. */
  private async send(
    agent: BeatAgent,
    first: HeartbeatOutboxRow,
    rows: HeartbeatOutboxRow[]
  ): Promise<DeliveryResult> {
    const text = rows.map((row) => row.text).join(BATCH_SEPARATOR);
    try {
      const beats = rows.map((row) => row.beatId);
      const marked = this.deps.store.beatsMark(beats) !== 'clean';
      const wroteIn = this.deps.store.beatChats(beats);
      if (first.rung === 'room' && first.roomId) {
        return this.deps.postToRoom(agent, first.roomId, text, '', marked, wroteIn);
      }
      if (first.rung === 'report') {
        // From the beat chat that raised it; after a restart, today's beat chat.
        const chat =
          this.reportChats.get(first.id) ?? this.deps.store.getState(agent.id)?.beatChatId ?? '';
        // It sends words those beats' chats wrote, so its own record says where they came from.
        if (chat) this.deps.store.passBeatWords(beats, chat);
        return await this.deps.sendToAgent(agent, chat, first.toAccount, text, marked);
      }
      return first.rung === 'note'
        ? await this.deps.deliverNote(agent, first.toAccount, text, marked, wroteIn)
        : await this.deps.deliverDm(agent, first.toAccount, text, marked, wroteIn);
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  /** A failed delivery: try again later, or drop it after the last try or a final refusal. */
  private retryOrDrop(
    agent: BeatAgent,
    rows: HeartbeatOutboxRow[],
    now: number,
    reason: string,
    final?: true
  ): void {
    const ids = rows.map((row) => row.id);
    const attempt = Math.max(...rows.map((row) => row.attempts)) + 1;
    const backoff = final ? undefined : DELIVERY_BACKOFF_MS[attempt - 1];
    if (backoff !== undefined) {
      this.deps.store.failedAttempt(ids, new Date(now + backoff).toISOString());
      return;
    }
    this.deps.store.closeOutbox(ids, 'dropped', new Date(now).toISOString());
    for (const id of ids) this.reportChats.delete(id);
    settleReports(this.deps, rows, false, new Date(now).toISOString());
    recordHeartbeatEvent({
      action: 'heartbeat.raised',
      agent,
      actAsAgent: true,
      outcome: 'failed',
      summary: final
        ? 'A message was not delivered: where it was going is not allowed for it now, so it was dropped.'
        : 'A message could not be delivered after five tries, so it was dropped.',
      reason,
    });
  }

  /** Record a raise that went out at once (a room post, a message to an agent). */
  private recordNow(
    agent: BeatAgent,
    result: DeliveryResult,
    summary: string,
    urgentText?: string
  ): void {
    recordHeartbeatEvent({
      action: result.ok ? 'heartbeat.delivered' : 'heartbeat.raised',
      agent,
      actAsAgent: true,
      outcome: result.ok ? 'ok' : 'failed',
      summary,
      ...(urgentText ? { reason: urgentText } : result.ok ? {} : { reason: result.reason }),
    });
  }
}
