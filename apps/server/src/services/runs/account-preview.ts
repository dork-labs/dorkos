/**
 * The account preview (DOR-5190): what admission would do about the account of
 * an agent's run that opens a chat, read before the caller starts it. Pure and
 * read-only: it turns the computer's facts into stay, move or neither, and the
 * space face (`SpaceTurnPort.previewAccount`) reads the facts and calls it.
 * Admission's answer at the start is the one acted on.
 *
 * @module services/runs/account-preview
 */
import type {
  AccountLeaveReason,
  NamedAccount,
  TurnAccountAnswer,
  TurnAccountFacts,
  TurnAccountFactsQuestion,
} from '@dorkos/shared/turn-account';
import { newChatAccount, openChatAccount, type AccountRuleSettings } from './admission.js';

/**
 * A preview of what admission would do about a run's account, read before the
 * run starts. Read-only and never a decision: a caller uses it only to choose
 * whether and how to start, and handles every answer admission then gives,
 * including one this did not predict.
 */
export type AccountPreview =
  | { kind: 'stay' }
  | {
      kind: 'move';
      to: NamedAccount;
      /** Why the run leaves the account it would use. */
      why: AccountLeaveReason;
    }
  | {
      kind: 'none';
      /** When the soonest account is usable again (ISO time), or `null` when unknown. */
      until: string | null;
      /** Only the main sign-in had room, and it is kept for the person's own work. */
      onlyMainHadRoom: boolean;
    };

/**
 * What a caller asks before it starts a run: the run's chat, runtime, folder,
 * hinted account and agent; whether its task runs only on its own account;
 * whether its chat's last turn ran into a limit; `freshChat` when it would open
 * a new chat rather than keep the one it names; and `carriesOn` when it keeps
 * the chat unless its account is out, and then carries its work on in a new
 * one (a room seat).
 */
export type AccountPreviewProbe = TurnAccountFactsQuestion & {
  pinned: boolean;
  afterLimit?: boolean;
  freshChat?: boolean;
  carriesOn?: boolean;
};

/**
 * Preview the account rule for a run that opens a chat, or one that carries an
 * open chat's work on elsewhere when it must. Nothing known, or a chat already
 * open that the caller keeps, answers `stay`.
 *
 * @param facts - What the computer knows about the accounts the run could use.
 * @param run - Whether the run is pinned to its account, whether its chat's last
 *   turn ran into a limit, whether the caller opens a fresh chat, whether it
 *   carries an open chat's work on in a new one when its account is out, and the time.
 * @param settings - The person's settings the account rule reads.
 */
export function previewAccountOf(
  facts: TurnAccountFacts,
  run: {
    pinned: boolean;
    afterLimit?: boolean | undefined;
    freshChat?: boolean | undefined;
    carriesOn?: boolean | undefined;
    now: number;
  },
  settings: AccountRuleSettings
): AccountPreview {
  if (!facts.ledger) return { kind: 'stay' };
  const { pinned, afterLimit, now } = run;
  const limit = afterLimit !== undefined ? { afterLimit } : {};
  // A chat already open stays where it is, unless the caller carries its work
  // on in a new chat when it must (a room seat): then the rule for an open
  // chat decides, which moves it only when its account is out or signed out.
  if (facts.chatOpen && run.freshChat !== true) {
    if (run.carriesOn !== true) return { kind: 'stay' };
    return previewOf(facts, openChatAccount(facts, { pinned, ...limit, now }, settings));
  }
  return previewOf(facts, newChatAccount(facts, { pinned, ...limit, now }, settings));
}

/** The preview of the rule's answer. */
function previewOf(
  facts: Extract<TurnAccountFacts, { ledger: true }>,
  answer: TurnAccountAnswer
): AccountPreview {
  switch (answer.kind) {
    case 'stay':
      return { kind: 'stay' };
    case 'start-on':
    case 'continue':
      return { kind: 'move', to: answer.to, why: answer.why };
    case 'wait':
      return {
        kind: 'none',
        until: answer.resetKnown ? new Date(answer.retryAt).toISOString() : null,
        onlyMainHadRoom: answer.onlyMainHadRoom,
      };
    case 'refuse':
      return { kind: 'none', until: facts.current.usableAgainAt, onlyMainHadRoom: false };
  }
}
