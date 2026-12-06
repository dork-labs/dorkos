/**
 * Which account a turn runs on (DOR-5190): the facts a computer reports about
 * the accounts a turn could run on, and the one pure rule that decides from
 * them ({@link decideTurnAccount}). The space side never reads usage or account
 * folders; it asks the computer that runs the turn, and decides with this rule.
 * Kept in shared because both sides of the turn port read it.
 *
 * The answers:
 *
 * - **stay**: the account has room, or nothing is known. Run there.
 * - **start-on**: the run opens a new chat and its account is out, nearly
 *   out or signed out: start it on another account. Costs nothing.
 * - **continue**: the run's chat is on an account that is out or signed out:
 *   the work goes on in a new chat on another account, linked to the old one.
 *   A chat that is only nearly out stays, since moving it costs a summary.
 * - **wait**: no account can take the work. `retryAt` is when the soonest one
 *   is usable again, else {@link ACCOUNT_RETRY_MS} from now; the run still
 *   ends by its own expiry.
 * - **refuse**: the run is pinned to its account, or it is a person's own
 *   turn, which is never moved without the person.
 *
 * A protected start (a hand-off's ending and the other sources that keep
 * their words at a private receipt) is never moved to a new chat: an out
 * account makes it wait.
 *
 * Among the accounts that can take the work, the one with the fewest live
 * runs wins, ties going to the computer's ranking, so two runs admitted close
 * together do not both land on the last account with room. The main sign-in
 * takes agent work only when the question allows it.
 *
 * @module shared/turn-account
 */

/**
 * What the computer knows about an account's room now.
 *
 * - `ok`: room in every window it watches.
 * - `nearly-out`: 95% or more of its 5-hour or weekly window.
 * - `out`: at its limit.
 * - `signed-out`: a turn or a login last saw it signed out.
 * - `unknown`: nobody has measured it yet; still worth trying.
 */
export type AccountRoom = 'ok' | 'nearly-out' | 'out' | 'signed-out' | 'unknown';

/** One account, as the computer reports it. */
export interface AccountFact {
  /** The account's id. */
  id: string;
  /** What the owner calls it, or `null` when unnamed. */
  label: string | null;
  /** Whether it is the runtime's main sign-in. */
  main: boolean;
  /** Its room now. */
  room: AccountRoom;
  /** When an `out` or `nearly-out` account is usable again (ISO time), or `null` when unknown. */
  usableAgainAt: string | null;
  /**
   * An `out` account whose full window stops one model only (see
   * {@link stopsOneModel}): its other models still have room. Absent otherwise.
   */
  outOnOneModel?: true;
  /** How many turns are running on it on this computer now. */
  liveRuns: number;
  /**
   * Whether a turn on it is proved to bill its own plan: not DorkOS credits,
   * no metered spend, and no API key, gateway token, key helper or other
   * endpoint in its settings. `false` when it bills per token or that cannot be
   * proved. Nothing picks such an account on its own (DOR-3248).
   */
  subscription: boolean;
}

/**
 * Whether a usage window stops one model rather than the whole account: a
 * per-model window (`seven_day_opus`, `seven_day_sonnet`, or a `model:*`
 * bucket). Every other window, and a spend limit, stops the account.
 *
 * @param window - The ledger window key.
 */
export function stopsOneModel(window: string): boolean {
  return (
    window === 'seven_day_opus' || window === 'seven_day_sonnet' || window.startsWith('model:')
  );
}

/** What the computer reports for one run. */
export type TurnAccountFacts =
  | {
      /** Nothing is known: another computer, or a runtime without a usage ledger. */
      ledger: false;
    }
  | {
      ledger: true;
      /**
       * Whether the run's chat already runs on an account (it has a
       * transcript): then `current` is that account, which the chat keeps.
       */
      chatOpen: boolean;
      /** The account the run would use. */
      current: AccountFact;
      /**
       * The other accounts the run could move to, best first: the same
       * runtime, already without DorkOS credits, accounts billed per token,
       * accounts kept out of automatic moves, accounts not allowed in the
       * project, and accounts not signed in.
       */
      others: readonly AccountFact[];
    };

/** A question with its runtime and folder resolved, as a computer's reader takes it. */
export type ResolvedAccountFactsQuestion = TurnAccountFactsQuestion & {
  runtime: string;
  cwd: string;
};

/** The answer when nothing is known. */
export const NO_ACCOUNT_LEDGER: TurnAccountFacts = { ledger: false };

/** What the space side asks the computer about one run. */
export interface TurnAccountFactsQuestion {
  /** The chat the run runs in. */
  sessionId: string;
  /** The runtime it runs on; when absent, the computer resolves the chat's or its agent's. */
  runtime?: string;
  /** Where it runs; when absent, its agent's folder. */
  cwd?: string;
  /** The account its caller hinted, if any. */
  accountHint?: string;
  /** The agent it runs as, by Mesh id, if any. */
  agentId?: string;
  /** The agent's home, when the caller knows it and Mesh may not (a room seat). */
  agentPath?: string;
}

/**
 * What the space side asks the computer when a run's chat is on an account
 * that cannot take the turn and admission answered `continue` (DOR-5190): make
 * the new chat the work goes on in, on the same runtime, with a summary of the
 * old one as its seed and the link saying why. Starts no turn.
 */
export interface ContinueChatRequest {
  /** The chat whose account is out. */
  sessionId: string;
  /** Why its account cannot take the turn. */
  why: AccountLeaveReason;
  /** When that account is usable again (ISO time), or `null` when unknown. */
  resetsAt: string | null;
}

/** The computer's answer: the new chat, or why none was made (a code). */
export type ContinueChatAnswer = { sessionId: string } | { refused: string };

/**
 * The refusal code for a chat whose work already went on in a new chat, often
 * because another run moved it on while this one asked: the run follows that
 * move (`FollowChatRequest`) rather than wait for the account (DOR-5190).
 */
export const CHAT_ALREADY_MOVED = 'ALREADY_MOVED';

/**
 * A person's own chat whose account is out (DOR-5190): admission refused the
 * person's turn, and the computer writes the chat's usage limit so the composer
 * offers the continue choices.
 */
export interface ChatAccountOutRequest {
  /** The person's chat. */
  sessionId: string;
  /** The chat's account, by its registry id. */
  accountId: string;
  /** When that account is usable again (ISO time), or `null` when unknown. */
  resetsAt: string | null;
}

/**
 * What a person hears when their own chat's account is out (DOR-5190): the turn
 * was not sent, and the composer offers the continue choices.
 *
 * @param account - The account's name.
 */
export function accountOutLine(account: string): string {
  return `${account} is out of usage. Continue on another account, or wait.`;
}

/**
 * How many automatic moves a run follows from the chat it was sent to: a chat
 * whose account ran out more often than this in a row is refused rather than
 * followed further (DOR-5190).
 */
export const MOVED_CHAT_MAX_HOPS = 5;

/** The computer is asked where an agent's run sent to a chat should run (DOR-5190). */
export interface FollowChatRequest {
  /** The chat the run was sent to. */
  sessionId: string;
  /** What started the run: the landing chat must be one it may write into. */
  originKind: string;
}

/**
 * Where the run goes: the chat its sent-to chat's automatic moves lead to
 * (`hops` 0 when it never moved), or why it goes nowhere: the moves lead in a
 * circle, run past {@link MOVED_CHAT_MAX_HOPS}, or end in a chat the run may
 * not write into.
 */
export type FollowChatAnswer =
  | { sessionId: string; hops: number }
  | { refused: 'link_loop' | 'too_many_hops' | 'not_addressable' };

/** Why a run waiting for an account ended: no account had room in time (DOR-5190). */
export const ACCOUNT_WAIT_ENDED = 'account_out_expired';

/** Why a run waiting for an account ended: its caller had a newer run (a task's next fire). */
export const ACCOUNT_WAIT_SUPERSEDED = 'account_out_superseded';

/**
 * The line an agent's work says when only the main sign-in had room
 * (DOR-5190): it is kept for the person's own work, and the setting lets
 * agents use it.
 */
export const MAIN_SIGN_IN_KEPT_LINE =
  'Your main sign-in has room and is kept for your own work. To let agents use it, go to Settings → Runtimes.';

// === The rule ===

/**
 * Why a run is held to its account. `task`: the task runs only on its own
 * account. `person`: a person named the account for this run.
 */
export type AccountPin = 'task' | 'person';

/** What the run asks. Read from the run, never from the computer. */
export interface TurnAccountQuestion {
  /** The run opens a new chat (nothing is carried, so moving it is free). */
  opensChat: boolean;
  /** A person's own turn: typed by a person, or a hand-over they are watching. */
  personsOwn: boolean;
  /** A protected start, whose words stay at a private receipt. */
  protectedStart: boolean;
  /** The chat's last turn ran into a usage limit that has not reset: its account counts as out. */
  afterLimit: boolean;
  /** Whether the main sign-in may take agent work (a setting; kept for a person's own work by default). */
  mainForAgents: boolean;
  /** The run's pin, or `null`. */
  pin: AccountPin | null;
  /** Epoch ms now. */
  now: number;
}

/** Why a run leaves its account. */
export type AccountLeaveReason = 'out' | 'nearly-out' | 'signed-out';

/** An account as a run's line names it. */
export interface NamedAccount {
  id: string;
  label: string | null;
}

/** The rule's answer for one run. */
export type TurnAccountAnswer =
  | { kind: 'stay' }
  | { kind: 'start-on'; to: NamedAccount; from: NamedAccount; why: AccountLeaveReason }
  | { kind: 'continue'; to: NamedAccount; from: NamedAccount; why: AccountLeaveReason }
  | {
      kind: 'wait';
      /** Epoch ms to look again. */
      retryAt: number;
      /** Whether `retryAt` is an account's known reset, rather than the default look-again. */
      resetKnown: boolean;
      why: AccountLeaveReason;
      /** Only the main sign-in had room, and it is kept for a person's own work. */
      onlyMainHadRoom: boolean;
    }
  | {
      kind: 'refuse';
      why: AccountLeaveReason;
      /** The pin that holds the run, or `null` for a person's own turn. */
      pin: AccountPin | null;
    };

/** How long a wait lasts when no account says when it is usable again. */
export const ACCOUNT_RETRY_MS = 15 * 60_000;

/** Why the run's own account must be left, or `null` when it may stay. */
function leaveReason(
  current: AccountFact,
  question: TurnAccountQuestion
): AccountLeaveReason | null {
  if (current.room === 'signed-out') return 'signed-out';
  if (question.afterLimit || current.room === 'out') return 'out';
  if (current.room === 'nearly-out' && question.opensChat) return 'nearly-out';
  return null;
}

/** Whether an account has room for more work. */
function hasRoom(account: AccountFact): boolean {
  return account.room === 'ok' || account.room === 'unknown';
}

/**
 * Whether an automatic choice may put agent work on this account: it has room
 * (or nobody has measured it), it is proved to bill its own plan (never an API
 * key, credits or anything metered, DOR-3248), and it is not the main sign-in
 * unless the person allowed agents there. The one filter the rule picks by; a person's
 * or an agent's own move to an account they name reads it too, so "who may be
 * picked" is decided in one place.
 *
 * @param account - The account.
 * @param opts.mainForAgents - Whether the main sign-in may take agent work.
 */
export function mayPickAccount(account: AccountFact, opts: { mainForAgents: boolean }): boolean {
  return hasRoom(account) && account.subscription && (opts.mainForAgents || !account.main);
}

/** The account with the fewest live runs, ties going to the earlier (better ranked). */
function leastBusy(accounts: readonly AccountFact[]): AccountFact | undefined {
  let best: AccountFact | undefined;
  for (const account of accounts) {
    if (best === undefined || account.liveRuns < best.liveRuns) best = account;
  }
  return best;
}

/** When to look again: the soonest usable-again time among the accounts that count, else the default. */
function retryAtOf(
  accounts: readonly AccountFact[],
  now: number
): { retryAt: number; resetKnown: boolean } {
  const times = accounts
    .map((account) => (account.usableAgainAt === null ? NaN : Date.parse(account.usableAgainAt)))
    .filter((at) => Number.isFinite(at) && at > now);
  return times.length === 0
    ? { retryAt: now + ACCOUNT_RETRY_MS, resetKnown: false }
    : { retryAt: Math.min(...times), resetKnown: true };
}

/** An account as a line names it. */
function named(account: AccountFact): NamedAccount {
  return { id: account.id, label: account.label };
}

/**
 * Decide which account a turn runs on. Pure.
 *
 * @param facts - What the computer reported for the run.
 * @param question - What the run asks.
 */
export function decideTurnAccount(
  facts: TurnAccountFacts,
  question: TurnAccountQuestion
): TurnAccountAnswer {
  if (!facts.ledger) return { kind: 'stay' };
  const { current } = facts;
  const why = leaveReason(current, question);
  if (why === null) return { kind: 'stay' };
  // Nearly out still has room: move only when the run is free to and another
  // account can take it; otherwise run where it is.
  const free = question.pin === null && !question.personsOwn && !question.protectedStart;
  if (why === 'nearly-out' && !free) return { kind: 'stay' };
  if (question.pin !== null) return { kind: 'refuse', why, pin: question.pin };
  if (question.personsOwn) return { kind: 'refuse', why, pin: null };

  const usable = facts.others.filter((account) => account.id !== current.id);
  // An account billed per token never takes work on its own, so its reset never counts either.
  const allowed = usable.filter(
    (account) => account.subscription && (question.mainForAgents || !account.main)
  );
  const to = question.protectedStart
    ? undefined
    : leastBusy(usable.filter((a) => mayPickAccount(a, question)));
  if (to === undefined && why === 'nearly-out') return { kind: 'stay' };
  if (to !== undefined) {
    return {
      kind: question.opensChat ? 'start-on' : 'continue',
      to: named(to),
      from: named(current),
      why,
    };
  }
  return {
    kind: 'wait',
    ...retryAtOf(question.protectedStart ? [current] : [current, ...allowed], question.now),
    why,
    onlyMainHadRoom:
      !question.protectedStart &&
      !question.mainForAgents &&
      usable.some((account) => account.main && account.subscription && hasRoom(account)),
  };
}
