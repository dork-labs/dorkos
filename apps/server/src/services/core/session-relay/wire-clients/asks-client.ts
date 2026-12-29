/**
 * The asks port on an agent computer whose home is another computer (spec
 * `space-computer-contract` §5.7, §7.4 and §15 D5, step W14): each ask goes to
 * the home as `asks.raise`, and only the home shows a card.
 *
 * - **Home away:** an ask is refused at once (`unwired`): nobody can see a card.
 * - **Dropped while waiting:** the ask goes again under the same id when the
 *   home is back, and joins the card already waiting there, so a person is
 *   asked once. Past {@link WIRE_ASK_DEADLINE_MS} it ends `timed_out`.
 * - **A standing decision with no card** is never sent: the home must check
 *   such a decision before it holds, which is a held call of its own (step
 *   W19). Until then it is not recorded, so the next use asks again.
 * - The `watch` handle the in-process port takes is not sent: no card for
 *   another computer is shown yet. The step that shows one must withdraw it
 *   when what it asks about changes, or bind the answer to the digest it
 *   showed (W14-4, W16).
 *
 * The computer entry (W20) composes this in place of the in-process asks.
 *
 * @module services/core/session-relay/wire-clients/asks-client
 */
import { AskAnswerSchema, type AskAnswer, type ComputerAsks } from '@dorkos/shared/computer-asks';
import type { RelayError } from '@dorkos/shared/session-relay';
import type { AsksRaiseCall } from '@dorkos/shared/wire/records';
import { ulid } from 'ulidx';
import { logger } from '../../../../lib/logger.js';

/** How long one ask may wait, across drops: the hold cap and its grace. */
export const WIRE_ASK_DEADLINE_MS = 11 * 60 * 1_000;

/** How often a dropped ask looks for its home to be back. */
const WIRE_ASK_RETRY_MS = 1_000;

/** What the asks client needs from the channel. */
export interface WireAsksDeps {
  /** Make one `asks.raise` call on the live connection; never rejects. */
  call(ask: AsksRaiseCall): Promise<{ ok: true; body: unknown } | { ok: false; error: RelayError }>;
  /** Whether the home answered this connection's first status and is connected now. */
  connected(): boolean;
  /** Whether this computer closed the link for good, so no answer can come. */
  closed?(): boolean;
  /** The clock (ms); the wall clock when not given. */
  now?: () => number;
  /** How long to wait before looking again; injectable for tests. */
  retryMs?: number;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The asks port over the wire.
 *
 * @param deps - The channel.
 */
export function wireComputerAsks(deps: WireAsksDeps): ComputerAsks {
  const now = deps.now ?? Date.now;
  const retryMs = deps.retryMs ?? WIRE_ASK_RETRY_MS;
  return {
    async raise(request): Promise<AskAnswer> {
      if (!deps.connected()) return { outcome: 'unwired' };
      const call: AsksRaiseCall = { op: 'asks.raise', id: ulid(), ask: request };
      const deadline = now() + WIRE_ASK_DEADLINE_MS;
      for (;;) {
        const outcome = await deps.call(call);
        if (outcome.ok) {
          const answer = AskAnswerSchema.safeParse(outcome.body);
          return answer.success ? answer.data : { outcome: 'unknown' };
        }
        // A home that cannot take asks, or refused this one, decides nothing.
        if (outcome.error.code !== 'internal') return { outcome: 'unwired' };
        // Still connected: the home failed the ask itself, and asking again would fail again.
        if (deps.connected()) return { outcome: 'unknown' };
        // The connection dropped: the same id joins the card when the home is back.
        do {
          if (deps.closed?.()) return { outcome: 'unwired' };
          if (now() >= deadline) return { outcome: 'timed_out' };
          await wait(retryMs);
        } while (!deps.connected());
      }
    },
    record(decision) {
      logger.info(
        '[SessionRelay] a standing decision is not sent to the home yet; the next use asks',
        {
          kind: decision.kind,
        }
      );
    },
    reaskedHooks: () => [],
    isReaskedHook: () => false,
  };
}
