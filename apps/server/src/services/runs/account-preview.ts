/**
 * The account preview (DOR-5190): what admission would do about the account of
 * an agent's run that opens a chat, read before the caller starts it. Pure and
 * read-only: it turns the computer's facts into stay, move or neither, and the
 * space face (`SpaceTurnPort.previewAccount`) reads the facts and calls it.
 * Admission's answer at the start is the one acted on.
 *
 * @module services/runs/account-preview
 */
import type { NamedAccount, TurnAccountFacts } from '@dorkos/shared/turn-account';
import { newChatAccount, type AccountRuleSettings } from './admission.js';

/**
 * A preview of what admission would do about a run's account, read before the
 * run starts. Read-only and never a decision: a caller uses it only to choose
 * whether and how to start, and handles every answer admission then gives,
 * including one this did not predict.
 */
export type AccountPreview =
  | { kind: 'stay' }
  | { kind: 'move'; to: NamedAccount }
  | {
      kind: 'none';
      /** When the soonest account is usable again (ISO time), or `null` when unknown. */
      until: string | null;
      /** Only the main sign-in had room, and it is kept for the person's own work. */
      onlyMainHadRoom: boolean;
    };

/**
 * Preview the account rule for a run that opens a chat. Nothing known, or a
 * chat already open that the caller keeps, answers `stay`.
 *
 * @param facts - What the computer knows about the accounts the run could use.
 * @param run - Whether the run is pinned to its account, whether its chat's last
 *   turn ran into a limit, whether the caller opens a fresh chat, and the time.
 * @param settings - The person's settings the account rule reads.
 */
export function previewAccountOf(
  facts: TurnAccountFacts,
  run: {
    pinned: boolean;
    afterLimit?: boolean | undefined;
    freshChat?: boolean | undefined;
    now: number;
  },
  settings: AccountRuleSettings
): AccountPreview {
  if (!facts.ledger || (facts.chatOpen && run.freshChat !== true)) return { kind: 'stay' };
  const { pinned, afterLimit, now } = run;
  const answer = newChatAccount(
    facts,
    { pinned, ...(afterLimit !== undefined ? { afterLimit } : {}), now },
    settings
  );
  switch (answer.kind) {
    case 'stay':
      return { kind: 'stay' };
    case 'start-on':
    case 'continue':
      return { kind: 'move', to: answer.to };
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
