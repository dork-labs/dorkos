/** A private prepared launch keeps one original run and hands over once without a start effect. */
import { RunIdSchema, StartTurnFieldsSchema } from '@dorkos/shared/turn-port';
import { RelayMessageContentSchema } from '@dorkos/shared/session-relay';
import { z } from 'zod';
import type { LaunchReservation } from '../../session/turn-port/index.js';
import type { HandOverNowDeps } from '../hand-over-now.js';
import {
  accountFactsOf,
  accountVerdictOf,
  goOnAccount,
  requestOf,
} from '../effects/handlers/start-turn.js';
import { startPayloadOf } from '../effects/start-payload.js';
import { belongsElsewhere } from '../remote-runs/remote-elsewhere.js';

// These runtimes keep their native IDs internal. The ordinary launch can also
// run runtimes that discover a new public chat ID while handing over input.
const checkedStart = StartTurnFieldsSchema.pick({
  sessionId: true,
  agentId: true,
  cwd: true,
  content: true,
  seedContext: true,
  launcher: true,
  runtime: true,
  permissionCeiling: true,
  carriedMarks: true,
  accountHint: true,
  askedByRef: true,
  origin: true,
  tier: true,
}).extend({
  content: RelayMessageContentSchema,
  runtime: z.enum(['codex', 'opencode']),
  origin: z.strictObject({ kind: z.literal('agent-launch') }),
  tier: z.literal('owner'),
});

/** The private release owner has already checked and consumed the approved plan. */
export interface PreparedHandover {
  start: z.input<typeof checkedStart>;
  runId: string;
  boot: string;
  reservation: LaunchReservation;
  /** Whether the exact release still belongs to this live owner after admission reads. */
  ownerIsCurrent(): boolean;
}

/** The facts an exact release owner can record after this immediate operation. */
export type PreparedHandoverAnswer =
  | { kind: 'accepted'; sessionId: string; messageId: string }
  | { kind: 'refused' | 'uncertain' | 'already-recorded' };

/** An internal handover used only after release ownership has been checked. */
export type PreparedHandoverPort = (release: PreparedHandover) => Promise<PreparedHandoverAnswer>;

/** Claim the original run, read normal admission, and hand over the checked input once. */
export async function handOverPreparedOnce(
  deps: Pick<
    HandOverNowDeps,
    'runs' | 'starts' | 'port' | 'computer' | 'admission' | 'admit' | 'now' | 'remote'
  >,
  release: PreparedHandover
): Promise<PreparedHandoverAnswer> {
  const { runId, reservation, boot, ownerIsCurrent } = release;
  const parsed = checkedStart.safeParse(release.start);
  if (!parsed.success || !RunIdSchema.safeParse(runId).success) return { kind: 'refused' };
  const input = parsed.data;
  const { sessionId, agentId, cwd, launcher } = input;
  const owner = { sessionId, runId };
  const computer = deps.computer();
  const prepared = computer?.prepared;
  if (!prepared) {
    if (reservation.heldFor(owner)) reservation.cancel();
    return { kind: 'refused' };
  }
  const ownsSlot = () => prepared.holdsSlot(reservation, owner);
  if (!ownsSlot()) return { kind: 'refused' };
  const { runs, starts } = deps;
  if (runs.get(runId)) return { kind: 'already-recorded' };

  let claimed = false;
  let attempted = false;
  const refuse = (why: string): PreparedHandoverAnswer => {
    if (claimed) starts.cancel(runId, why);
    return { kind: 'refused' };
  };
  try {
    const current = () =>
      boot === runs.epoch && ownerIsCurrent() && prepared.isOriginalChat(sessionId);
    if (!current() || !agentId || !cwd || launcher?.kind !== 'agent') return refuse('start_failed');
    // A prepared launch runs only in this Mac's own chat: never for an agent on another computer (W15).
    if (belongsElsewhere(deps.remote, sessionId, agentId)) return refuse('runs_elsewhere');
    const run = runs.create({
      id: runId,
      chatKey: sessionId,
      agentId,
      status: 'queued',
      openedBy: 'caller',
      origin: input.origin,
      ...(input.askedByRef ? { askedByRef: input.askedByRef } : {}),
    });
    claimed = true;
    const followed = await computer?.followChat?.({ sessionId, originKind: input.origin.kind });
    if (followed && ('refused' in followed || followed.sessionId !== sessionId))
      return refuse('chat_moved');

    const start = startPayloadOf({ ...input, protectedWords: true });
    const admitted = { ...run, origin: input.origin };
    const facts = await accountFactsOf(deps, admitted, start);
    if (!current() || runs.get(runId)?.status !== 'queued' || !ownsSlot())
      return refuse('start_failed');
    const verdict = deps.admit(admitted, start, {
      ...deps.admission,
      runs,
      machineFull: () => !ownsSlot() && deps.admission.machineFull(),
    });
    if ('wait' in verdict) return refuse('refused_busy');

    const account = accountVerdictOf(deps, admitted, start, facts, deps.now());
    // An absent hint approved no ledger selection either.
    if (!('go' in account) || account.moved || account.accountRef !== start.accountHint)
      return refuse('account_not_allowed');
    goOnAccount(deps, run, account);

    // Its agent may have moved while the account facts were read (W18).
    if (belongsElsewhere(deps.remote, sessionId, agentId)) return refuse('runs_elsewhere');
    attempted = true;
    const handed = await prepared.handOver(
      requestOf(run, input.origin, input.content, start, account),
      { reservation, ownerIsCurrent: current }
    );
    if ('refused' in handed.answer) return refuse(handed.answer.refused);
    if (handed.receipt?.queued) return refuse('refused_busy');
    return handed.receipt?.canonicalId === sessionId && handed.receipt.outcome.messageId === runId
      ? { kind: 'accepted', sessionId, messageId: runId }
      : { kind: 'uncertain' };
  } catch {
    if (!attempted) return refuse('start_failed');
    starts.cancel(runId, 'outcome_unknown');
    return { kind: 'uncertain' };
  } finally {
    reservation.cancel();
  }
}
