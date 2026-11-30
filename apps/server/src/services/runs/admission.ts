/**
 * Admission (spec `turns-survive-restarts` §3.5, DOR-5157): the one place
 * that decides whether a waiting run may be handed to a computer now, or
 * waits, and why. The `start_turn` handler asks it before the computer face
 * is called, so **waiting is a space-side answer**: the computer face (and
 * later the wire) has no "waiting" answer, only accepted or refused.
 *
 * It applies only what exists today, in the spec's order:
 *
 * 1. **The agent is paused.** A person's own chat goes on, so the computer
 *    face refuses it as `agent_paused` and the person sees today's error.
 *    A mini app's send or start is refused at `start()` as today, nothing
 *    saved (`SpaceTurnPort.start`), until a person can see a waiting run and
 *    take it back. Any other run, and a mini app's run a pause reached after
 *    it was accepted, waits (`paused`) until the pause is lifted.
 * 2. **The chat is busy.** A run whose words stay at their source waits
 *    (`chat_busy`) while the chat has a live run, and is woken when that run
 *    lets go. On a Mac a run whose words wait in the composer skips this: the
 *    dispatcher queues it as a row a person can see (§4.7).
 * 3. **The machine is full.** A run nobody typed into waits (`machine_full`)
 *    while every slot under `runtimes.maxAgentChats` is taken, and is woken
 *    when a run lets go of one. Words that wait in the composer of a chat a
 *    live run holds add no turn beside it, so they take no slot (as a mini
 *    app's message into a busy chat never has). The check and the slot's claim happen in one
 *    synchronous step: nothing awaits between this answer and the computer
 *    face's own claim at the top of `dispatchSessionMessage`.
 * 4. **The account** the caller hinted passes through as `accountRef`
 *    (DOR-5190 replaces the choice).
 *
 * 5. **The scheduler's cap.** A timer's fire of a task (nobody watching it)
 *    waits (`machine_full`) while as many task turns as
 *    `scheduler.maxConcurrentRuns` allows are running, and is woken when one
 *    lets go (`schedule-cap.ts`, T12); the fire is no longer skipped. A run a
 *    person or an agent started counts toward the cap but is never held by
 *    it, as before.
 *
 * 6. **New chats from the web.** A message that opens a chat started from
 *    the web through the session relay waits (`machine_full`) while
 *    `WEB_NEW_CHATS_MAX` such chats have a turn going, and is woken when one
 *    lets go (`web-chat-cap.ts`, T6); the relay no longer refuses it.
 *
 * 7. **A new direct chat not open yet.** A chat message that joined a new
 *    direct chat whose first message has not started waits behind that
 *    message, with its reason (DOR-5512): the chat is born when the first
 *    starts, so nothing may start in it before. It is woken when the first
 *    starts, and goes with it when it never does (`start-turns.ts`). Checked
 *    right after the pause, so a joined message never takes a slot of its own.
 *
 * The rest have a slot and no rule yet: an agent busy in another room (T10,
 * rooms' own callers), the memory budget (DOR-5192), a playbook (DOR-5187,
 * absent rather than `null` on the port).
 *
 * @module services/runs/admission
 */
import {
  personsOwnStart,
  wordsWaitInComposer,
  type TurnOrigin,
  type WaitReason,
} from '@dorkos/shared/turn-port';
import type { StartPayload } from './effects/start-payload.js';
import type { RunStore, TurnRun } from './run-store.js';

/** Admission's answer for one run. */
export type AdmissionVerdict =
  | { go: true; accountRef?: string }
  | {
      wait: WaitReason;
      /** Epoch ms to look again, when admission knows one; else the handler's backoff. */
      retryAt?: number;
    };

/** What admission reads. Each is today's source for its check (§3.5). */
export interface AdmissionDeps {
  runs: RunStore;
  /**
   * The paused agent a turn is for, by Mesh id, else by its folder, else by
   * the agent its chat is bound to; `undefined` when not paused.
   */
  pausedAgent: (
    agentId: string | null,
    cwd: string | undefined,
    sessionId: string
  ) => { name: string } | undefined;
  /** Whether every launch slot under `runtimes.maxAgentChats` is taken. */
  machineFull: () => boolean;
  /** Whether every slot under `scheduler.maxConcurrentRuns` is taken (a task's run only). */
  scheduleFull?: () => boolean;
  /** Whether every slot for a chat started from the web is taken (`web-chat-cap.ts`). */
  webChatsFull?: () => boolean;
  /** Whether a run's start opens a new direct chat (its `start_turn` carries `newDirectChat`). */
  opensChat?: (runId: string) => boolean;
  /**
   * The room rule (T10b, §3.10): a room trigger's run waits while its room and
   * member's hold is taken (`chat_busy`) or its agent has no place left, or a
   * run ahead of it in the agent's line may go first (`agent_busy`). Absent
   * where no rooms domain is wired.
   */
  roomRule?: (
    run: TurnRun,
    start: Pick<StartPayload, 'roomTrigger'>
  ) => Extract<AdmissionVerdict, { wait: unknown }> | undefined;
}

/** A run that has not started yet: waiting, or its launch under way. */
const NOT_STARTED: ReadonlySet<TurnRun['status']> = new Set(['queued', 'starting']);

/**
 * The first message of a chat message's new direct chat, while it has not
 * started: what a message that joined that chat waits behind (DOR-5512). Read
 * from the run record and its outbox, so a restart keeps the answer.
 *
 * @param run - The run asking.
 * @param deps - The run record, and what says a run opens its chat.
 * @returns The opening run, or `undefined` when nothing opens the chat ahead of it.
 */
function openingRunAhead(
  run: TurnRun,
  deps: Pick<AdmissionDeps, 'runs' | 'opensChat'>
): TurnRun | undefined {
  const opensChat = deps.opensChat;
  if (run.origin?.kind !== 'chat-message' || !opensChat) return undefined;
  return deps.runs
    .shownRunsOf(run.sessionId)
    .open.find(
      (ahead) =>
        ahead.chatSeq < run.chatSeq &&
        NOT_STARTED.has(ahead.status) &&
        ahead.queueMessageId === null &&
        opensChat(ahead.id)
    );
}

/**
 * Whether a run counts toward the launch cap: every start that is not a
 * person's own (§3.5, §3.9; `countsTowardLaunchCap` in `launch-session.ts`).
 *
 * @param origin - What started the run.
 * @param unattended - Whether nobody is watching it (its start's `unattended`).
 */
export function countsTowardCap(origin: TurnOrigin, unattended?: boolean): boolean {
  // A room's turn never counted: no room path ever set `countsTowardLaunchCap` (T10).
  return !personsOwnStart({ origin, unattended }) && origin.kind !== 'room';
}

/**
 * Whether a chat's live run is only the tail of a room's own last turn there
 * (DOR-1230): a room's chat is its (room, member) conversation, so a room's
 * run in it is that member's own, and a re-mention waits it out in the
 * dispatcher rather than meeting a busy chat.
 */
// It stays: a room trigger's waiting run meets its own member's turn in the
// room rule (`room-admission.ts`) first, and a room's asides and hand-off seat
// turns still end when busy rather than wait (T10b-1, ruling Q4).
function roomOwnTail(run: TurnRun & { origin: TurnOrigin }, live: TurnRun | undefined): boolean {
  return run.origin.kind === 'room' && live?.origin?.kind === 'room';
}

/**
 * Decide whether a waiting run may be handed over now.
 *
 * @param run - The run, `queued`, with its origin.
 * @param start - Its `start_turn` payload: where it runs and the account it hinted.
 * @param deps - Today's sources.
 * @returns `go`, with what to hand over, or why it waits.
 */
export function admit(
  run: TurnRun & { origin: TurnOrigin },
  start: Pick<StartPayload, 'cwd' | 'accountHint' | 'unattended' | 'roomTrigger' | 'chatBox'>,
  deps: AdmissionDeps
): AdmissionVerdict {
  const ownStart = personsOwnStart({ origin: run.origin, unattended: start.unattended });
  if (!ownStart && deps.pausedAgent(run.agentId, start.cwd, run.sessionId))
    return { wait: 'paused' };
  const opening = openingRunAhead(run, deps);
  if (opening) return { wait: opening.waitReason ?? 'chat_busy' };
  const live = deps.runs.liveRunOf(run.sessionId);
  const chatBusy = live !== undefined && live.id !== run.id && !roomOwnTail(run, live);
  const composer = wordsWaitInComposer({
    origin: run.origin,
    chatBox: start.chatBox,
    notAfter: run.notAfter,
  });
  if (!composer && chatBusy) return { wait: 'chat_busy' };
  const room = start.roomTrigger ? deps.roomRule?.(run, start) : undefined;
  if (room) return room;
  if (
    countsTowardCap(run.origin, start.unattended) &&
    !(composer && chatBusy) &&
    deps.machineFull()
  ) {
    return { wait: 'machine_full' };
  }
  if (run.origin.kind === 'schedule' && start.unattended === true && deps.scheduleFull?.()) {
    return { wait: 'machine_full' };
  }
  if (run.origin.kind === 'session-relay' && run.origin.newChat === true && deps.webChatsFull?.()) {
    return { wait: 'machine_full' };
  }
  return {
    go: true,
    ...(start.accountHint !== undefined ? { accountRef: start.accountHint } : {}),
  };
}
