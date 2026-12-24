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
 * 4. **The account** ({@link admitAccount}, DOR-5190): asked right after
 *    `admit` lets a run go, with the facts the computer reported, and in the
 *    same synchronous step. An agent's run that opens a chat (a scheduled run,
 *    a beat, a spin-off, a message to another agent) on an account that is
 *    out, nearly out or signed out starts on another account with room. With
 *    none, a scheduled run, a spin-off or a message waits (`account_out`) until
 *    the soonest is usable again; a beat goes where its loop pointed it, since
 *    its loop asked first. A task pinned to its account ends with the line
 *    that says so. The main sign-in takes agent work only when the person's
 *    `runtimes.agentsUseMainSignIn` allows it. An agent's run whose chat is
 *    already open (a room seat's turn included) keeps its chat's account
 *    unless that account is out or signed out; then its work goes on in a new
 *    chat on another account (`continueIn`), made by the computer, which the
 *    run moves into before it starts. A person's own turn in a chat whose
 *    account is out is never moved and never spent on that account: it ends
 *    `account_out`, and the composer offers the continue choices. Any other
 *    person's own turn, and every other kind, passes the caller's hint
 *    through. The account a run goes on is written on it once, so a restart
 *    starts it on the same one.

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
import {
  type TurnAccountFacts,
  decideTurnAccount,
  type AccountLeaveReason,
  type TurnAccountAnswer,
} from '@dorkos/shared/turn-account';
import type { StartPayload } from './effects/start-payload.js';
import type { RunStore, TurnRun } from './run-store.js';
import { noteAgentChatCapWait } from './run-turn-stream.js';
import type { AccountMove } from './turn-port.js';
import type { ContinuedRun } from './effects/move-waiting-run.js';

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
  /**
   * Whether an automatic account move may land agent work on the main sign-in
   * (`runtimes.agentsUseMainSignIn`, DOR-5190). Absent reads as no.
   */
  mainForAgents?: () => boolean;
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
 * @internal Exported for testing.
 */
export function countsTowardCap(origin: TurnOrigin, unattended?: boolean): boolean {
  // A room's turn never counted: no room path ever set `countsTowardLaunchCap` (T10).
  return !personsOwnStart({ origin, unattended }) && origin.kind !== 'room';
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
  start: Pick<
    StartPayload,
    | 'cwd'
    | 'accountHint'
    | 'unattended'
    | 'roomTrigger'
    | 'chatBox'
    | 'protectedWords'
    | 'commandIntent'
  >,
  deps: AdmissionDeps
): AdmissionVerdict {
  const ownStart = personsOwnStart({ origin: run.origin, unattended: start.unattended });
  if (!ownStart && deps.pausedAgent(run.agentId, start.cwd, run.sessionId))
    return { wait: 'paused' };
  const opening = openingRunAhead(run, deps);
  if (opening) return { wait: opening.waitReason ?? 'chat_busy' };
  const live = deps.runs.liveRunOf(run.sessionId);
  const chatBusy = live !== undefined && live.id !== run.id;
  const composer = wordsWaitInComposer({
    origin: run.origin,
    chatBox: start.chatBox,
    notAfter: run.notAfter,
    protectedWords: start.protectedWords,
    // A command intent is never a composer's words, so a busy chat holds it (W9).
    commandIntent: start.commandIntent,
  });
  if (!composer && chatBusy) return { wait: 'chat_busy' };
  const room = start.roomTrigger ? deps.roomRule?.(run, start) : undefined;
  if (room) return room;
  // Noted apart from the shared `machine_full`, so only this limit's wait offers its control (DOR-3441).
  const capHeld =
    countsTowardCap(run.origin, start.unattended) && !(composer && chatBusy) && deps.machineFull();
  noteAgentChatCapWait(run.id, capHeld);
  if (capHeld) return { wait: 'machine_full' };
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

/**
 * The turn kinds the account rule moves at admission (DOR-5190): a scheduled
 * run, a beat, an agent's spin-off, a message an agent sends and a room seat's
 * turn, for a chat it opens or one it carries on in a new chat. Every other
 * kind passes its caller's hint through; a person's own turn is never moved,
 * only ended when its chat's account is out ({@link admitAccount}).
 */
const ACCOUNT_RULE_ORIGINS: ReadonlySet<TurnOrigin['kind']> = new Set([
  'schedule',
  'heartbeat',
  'agent-launch',
  'chat-message',
  'room',
]);

/**
 * The kinds that wait for an account with room. A beat never waits: its loop
 * asked first (`SpaceTurnPort.previewAccount`) and skips a beat no account can
 * take, so one that meets no room here goes where its loop pointed it.
 */
const ACCOUNT_WAIT_ORIGINS: ReadonlySet<TurnOrigin['kind']> = new Set([
  'schedule',
  'agent-launch',
  'chat-message',
]);

/**
 * How long past an account's known reset a scheduled run still waits for it:
 * long enough for the reset to be read, so a run that still meets no room
 * afterwards ends instead of waiting for the next one.
 */
const ACCOUNT_RESET_GRACE_MS = 5 * 60_000;

/** The longest a run waits for an account when no reset is known. */
const SCHEDULED_ACCOUNT_WAIT_MS = 24 * 60 * 60_000;

/**
 * When a run's account wait ends (DOR-5190): just after the reset it waits
 * for, or a day after it began waiting when none is known. A task's next fire
 * ends its run's wait sooner (`SpaceTurnPort.withdrawAccountWait`).
 *
 * @param wait - Admission's account wait.
 * @param now - Epoch ms now.
 */
export function accountWaitDeadline(
  wait: { retryAt: number; resetKnown: boolean },
  now: number
): number {
  return wait.resetKnown ? wait.retryAt + ACCOUNT_RESET_GRACE_MS : now + SCHEDULED_ACCOUNT_WAIT_MS;
}

/**
 * Whether a chat's last turn ran into a usage limit that has not reset: its
 * account then counts as out, whatever the usage the computer last read says
 * (a room's re-run after a limit). Read from the run record.
 *
 * @param runs - The run record.
 * @param chatKey - The chat.
 * @param usableAgainAt - When the chat's account is usable again, when known.
 * @param now - Epoch ms now.
 */
export function lastTurnHitLimit(
  runs: Pick<RunStore, 'shownRunsOf'>,
  chatKey: string,
  usableAgainAt: string | null,
  now: number
): boolean {
  if (runs.shownRunsOf(chatKey).lastEnded?.ending !== 'limited') return false;
  return usableAgainAt === null || Date.parse(usableAgainAt) > now;
}

/** Whether the account rule decides a run's account. */
export function accountRuleDecides(origin: TurnOrigin): boolean {
  return ACCOUNT_RULE_ORIGINS.has(origin.kind);
}

/**
 * Whether admission's account step reads the facts of a run's accounts: the
 * rule decides its account, or it is a person's own turn, whose chat's account
 * may be out (DOR-5190).
 *
 * @param origin - What started the run.
 * @param unattended - Whether nobody is watching it (its start's `unattended`).
 */
export function accountStepReads(origin: TurnOrigin, unattended?: boolean): boolean {
  return accountRuleDecides(origin) || personsOwnStart({ origin, unattended });
}

/** What the account rule reads from the person's settings. */
export interface AccountRuleSettings {
  /** An automatic move may land agent work on the main sign-in (`runtimes.agentsUseMainSignIn`). */
  mainForAgents: boolean;
}

/** The account step's answer: go (maybe on another account), wait, or end. */
export type AccountVerdict =
  | { go: true; accountRef?: string; moved?: AccountMove }
  /**
   * The run's chat is on an account that cannot take the turn: the work goes
   * on in a new chat on `to`, made by the computer, which the run moves into
   * before it starts (`continueRunInChat`). A chat never changes account.
   */
  | { continueIn: ContinuedRun & { resetsAt: string | null } }
  | {
      wait: 'account_out';
      retryAt: number;
      resetKnown: boolean;
      onlyMainHadRoom: boolean;
      /** The account the run would use, by its id: the one it waits on. */
      waitsOn: string;
    }
  | {
      /**
       * `account_pinned`: a task held to its account, which cannot take the
       * turn. `account_out`: a person's own turn in a chat whose account is out
       * (DOR-5190): never moved without them, it ends, and the composer offers
       * the continue choices.
       */
      refuse: 'account_pinned' | 'account_out';
      account: { id: string; name: string; why: AccountLeaveReason; until: string | null };
    };

/**
 * The rule's answer for an agent's run that opens a chat, as admission asks it.
 *
 * @param facts - What the computer reported.
 * @param run.pinned - Whether its task runs only on its own account.
 * @param run.afterLimit - Its chat's last turn ran into a limit, so its account counts as out.
 * @param run.now - Epoch ms now.
 * @param settings - The person's settings the rule reads.
 */
export function newChatAccount(
  facts: TurnAccountFacts,
  run: { pinned: boolean; afterLimit?: boolean; now: number },
  settings: AccountRuleSettings
): TurnAccountAnswer {
  return decideTurnAccount(facts, {
    opensChat: true,
    personsOwn: false,
    protectedStart: false,
    afterLimit: run.afterLimit === true,
    mainForAgents: settings.mainForAgents,
    pin: run.pinned ? 'task' : null,
    now: run.now,
  });
}

/**
 * The rule's answer for an agent's run whose chat is open, when its caller
 * carries the work on in a new chat if it must (a room seat): it moves only
 * when the chat's account is out or signed out, never when it is only nearly
 * out, since moving it costs a summary.
 *
 * @param facts - What the computer reported.
 * @param run.pinned - Whether its account is pinned.
 * @param run.afterLimit - Its chat's last turn ran into a limit, so its account counts as out.
 * @param run.now - Epoch ms now.
 * @param settings - The person's settings the rule reads.
 */
export function openChatAccount(
  facts: TurnAccountFacts,
  run: { pinned: boolean; afterLimit?: boolean; now: number },
  settings: AccountRuleSettings
): TurnAccountAnswer {
  return decideTurnAccount(facts, {
    opensChat: false,
    personsOwn: false,
    protectedStart: false,
    afterLimit: run.afterLimit === true,
    mainForAgents: settings.mainForAgents,
    pin: run.pinned ? 'task' : null,
    now: run.now,
  });
}

/**
 * Which account a run admission let go runs on (step 4). Synchronous: the
 * facts were read before `admit`, and nothing awaits between this answer and
 * the slot's claim.
 *
 * @param run - The run, with its origin.
 * @param start - Its saved start: the hinted account, and the task's pin.
 * @param facts - What the computer reported about the run's accounts.
 * @param now - Epoch ms now.
 * @param settings - The person's settings the rule reads.
 */
export function admitAccount(
  run: TurnRun & { origin: TurnOrigin },
  start: Pick<StartPayload, 'accountHint' | 'task' | 'unattended'>,
  facts: TurnAccountFacts,
  now: number,
  settings: AccountRuleSettings,
  opts: { afterLimit?: boolean } = {}
): AccountVerdict {
  const hinted = start.accountHint !== undefined ? { accountRef: start.accountHint } : {};
  // Decided once: a run let go before a restart goes on the same account after it.
  if (run.accountRef !== null) return { go: true, accountRef: run.accountRef };
  // A person's own turn is never moved without the person.
  const ownTurn = personsOwnStart({ origin: run.origin, unattended: start.unattended });
  if (ownTurn) return ownTurnVerdict(facts) ?? { go: true, ...hinted };
  if (!accountRuleDecides(run.origin) || !facts.ledger) return { go: true, ...hinted };
  // A chat that already runs on an account keeps it, unless that account
  // cannot take the turn: then the work goes on in a new chat. A beat's loop
  // starts a fresh chat itself when it must (it carries nothing on), so a
  // beat's open chat keeps its account.
  if (facts.chatOpen) {
    return run.origin.kind === 'heartbeat'
      ? { go: true, accountRef: facts.current.id }
      : openChatVerdict(run, start, facts, now, settings, opts.afterLimit === true);
  }
  const answer = newChatAccount(
    facts,
    { pinned: start.task?.accountPinned === true, now },
    settings
  );
  switch (answer.kind) {
    case 'stay':
      return { go: true, accountRef: facts.current.id };
    case 'start-on':
    case 'continue':
      return {
        go: true,
        accountRef: answer.to.id,
        moved: { from: answer.from, to: answer.to, why: answer.why },
      };
    case 'wait':
    case 'refuse':
      return heldVerdict(run, start, facts, answer);
  }
}

/**
 * A person's own turn in a chat whose account is out (DOR-5190, decided Q3):
 * never moved without the person, and never spent on an account that cannot
 * take it, so admission ends it with `account_out`. Only an open chat whose
 * account the ledger reads out on a window that stops the whole account. A new
 * chat, a signed-out account (the runtime's own sign-in error says it), and a
 * window that stops one model (the person may be on, or switching to, another)
 * go as before.
 *
 * Only the ledger decides, never the chat's last turn running into a limit:
 * that limit is already the chat's own (the runtime wrote it, so the box shows
 * the choices), and a reset window would otherwise keep the chat refused while
 * the account still has room.
 *
 * @returns The refusal, or `undefined` when the turn goes as before.
 */
function ownTurnVerdict(facts: TurnAccountFacts): AccountVerdict | undefined {
  if (!facts.ledger || !facts.chatOpen) return undefined;
  const { room, outOnOneModel } = facts.current;
  if (room !== 'out' || outOnOneModel === true) return undefined;
  return { refuse: 'account_out', account: accountOf(facts, 'out') };
}

/** The account a refusal names: its chat's own. */
function accountOf(
  facts: Extract<TurnAccountFacts, { ledger: true }>,
  why: AccountLeaveReason
): Extract<AccountVerdict, { refuse: unknown }>['account'] {
  const { current } = facts;
  return { id: current.id, name: current.label ?? current.id, why, until: current.usableAgainAt };
}

/**
 * The account step for an agent's run whose chat is open (DOR-5190): it stays
 * on its chat's account unless that account is out or signed out, and then
 * goes on in a new chat (`continueIn`), waits for an account with room, or,
 * pinned, ends saying so.
 */
function openChatVerdict(
  run: TurnRun & { origin: TurnOrigin },
  start: Pick<StartPayload, 'accountHint' | 'task'>,
  facts: Extract<TurnAccountFacts, { ledger: true }>,
  now: number,
  settings: AccountRuleSettings,
  afterLimit: boolean
): AccountVerdict {
  const answer = openChatAccount(
    facts,
    { pinned: start.task?.accountPinned === true, afterLimit, now },
    settings
  );
  switch (answer.kind) {
    case 'stay':
    case 'start-on':
      return { go: true, accountRef: facts.current.id };
    case 'continue':
      return {
        continueIn: {
          from: answer.from,
          to: answer.to,
          why: answer.why,
          resetsAt: facts.current.usableAgainAt,
        },
      };
    case 'wait':
    case 'refuse':
      return heldVerdict(run, start, facts, answer);
  }
}

/**
 * What admission does when the rule finds no account to move to: a run that
 * waits for one waits on its own account's reset, any other goes where its
 * caller pointed it, and a pinned run ends with the line that names its account.
 */
function heldVerdict(
  run: TurnRun & { origin: TurnOrigin },
  start: Pick<StartPayload, 'accountHint'>,
  facts: Extract<TurnAccountFacts, { ledger: true }>,
  answer: Extract<TurnAccountAnswer, { kind: 'wait' | 'refuse' }>
): AccountVerdict {
  if (answer.kind === 'refuse')
    return { refuse: 'account_pinned', account: accountOf(facts, answer.why) };
  if (!ACCOUNT_WAIT_ORIGINS.has(run.origin.kind)) {
    return start.accountHint !== undefined
      ? { go: true, accountRef: start.accountHint }
      : { go: true };
  }
  return {
    wait: 'account_out',
    retryAt: answer.retryAt,
    resetKnown: answer.resetKnown,
    onlyMainHadRoom: answer.onlyMainHadRoom,
    waitsOn: facts.current.id,
  };
}
