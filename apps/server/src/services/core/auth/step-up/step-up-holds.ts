/**
 * The actions waiting on a "Confirm it's you" step-up (DOR-3234), and the
 * statement each is bound to.
 *
 * A guarded route never runs its action on the first ask. It holds it here,
 * with the one function that commits it, and answers with the held action's
 * id. The person then confirms that id, and only that id: the action, its
 * hash and the sentence the sheet shows were all fixed by the server when it
 * held it. Nothing the app sends afterwards can change what runs.
 *
 * - **Bound to one action.** The statement carries the action's kind, its
 *   target and a canonical hash of its input, with a fresh nonce.
 * - **Short-lived.** {@link STEP_UP_TTL_MS}, then a timer removes it, with
 *   whatever its commit closed over.
 * - **Single use.** {@link takeHeldStepUp} removes it before it commits, so
 *   it can never run twice.
 * - **Bound to the browser that asked.** It records the session that held
 *   it, and the routes refuse any other.
 * - **In memory.** A restart drops every held action, which the sheet reads
 *   as "That took too long. Nothing changed."
 *
 * The statement is a separate type from the relay's approval statement
 * (`@dork-labs/cloud-api`), and {@link parseLocalStepUpStatement} refuses
 * anything else, so a statement made for one can never pass for the other.
 *
 * @module services/core/auth/step-up/step-up-holds
 */
import { randomBytes } from 'node:crypto';
import { ulid } from 'ulidx';

import {
  LOCAL_STEP_UP_STATEMENT_TYPE,
  LocalStepUpStatementV1Schema,
  STEP_UP_MAX_PASSWORD_TRIES,
  STEP_UP_TTL_MS,
  type LocalStepUpStatementV1,
  type StepUpActionKind,
} from '@dorkos/shared/step-up';

import type { Problem } from '@dorkos/shared/problem';

import type { RequestFacts } from '../../../../http/request-facts.js';
import { hashApprovalInput } from '../../approvals/approval-input-hash.js';
import { logger, logError } from '../../../../lib/logger.js';

/** The most actions held at once; new callers wait when the pool is full. */
export const MAX_HELD_STEP_UPS = 16;
/**
 * New actions are refused once one browser reaches this cap.
 *
 * @internal Exported for testing.
 */
export const MAX_HELD_STEP_UPS_PER_SESSION = 4;
/** A browser or the shared pool has reached its hold cap. */
export class HeldStepUpCapacityError extends Error {
  constructor() {
    super('Too many actions are waiting. Try again shortly.');
  }
}

/** What committing a held action answered: its own status and body. */
export interface StepUpCommitResult {
  status: number;
  body: unknown;
}

/** What a guarded route holds. */
export interface StepUpActionInput {
  /** Release resources if this action is discarded without committing. */
  onDiscard?: () => void;
  kind: StepUpActionKind;
  /** What it acts on, in the server's words. */
  target: string;
  /** Exactly what will run, as plain JSON; its hash binds the statement. */
  input: unknown;
  /** A server-owned request snapshot, re-read immediately before committing. */
  binding?: { hash: string; currentHash: () => string | undefined };
  /** The sheet's sentence, built by the server from `input`, never from a name an agent chose alone. */
  reason: string;
  /** What the audit log says instead of `reason`, when that names something only the person should read. */
  auditReason?: string;
  /** Quiet extra lines for the sheet. */
  notes?: readonly string[];
  /** The notes to look at twice. Each one is in `notes` too. */
  warnings?: readonly string[];
  /** The confirm button's words, when the kind alone doesn't say what it does. */
  confirmLabel?: string;
  /**
   * The confirming request's own bars, run before anything about the hold is
   * looked at (its time, its browser, the password, its one use): why they
   * refused, or `undefined` to go on. A refusal leaves the hold as it was and
   * is answered as a missing hold, so it tells the caller nothing about it
   * (DOR-4978, Security t1j). Never stores what a bar let through.
   */
  admit?: (confirming: RequestFacts) => string | undefined;
  /**
   * What the browser that asked reads when {@link admit} refuses its confirm for the caller bar,
   * instead of a missing hold. Any other browser still reads a missing hold.
   */
  refusedConfirm?: Problem;
  /**
   * Run the action. Called once, only after a step-up passed, never with the
   * request that held it in scope: it must re-check anything that may have
   * changed in the meantime, its own person bar included, and answer the way
   * the route would have.
   *
   * @param confirming - The request that confirmed it: the same browser
   *   session, already checked to be a person in this server's own page.
   */
  commit: (confirming: RequestFacts) => Promise<StepUpCommitResult>;
}

/** One held action. */
export interface HeldStepUp {
  onDiscard?: StepUpActionInput['onDiscard'];
  statement: LocalStepUpStatementV1;
  /** Full action identity for replacement; a display binding may be shared by distinct actions. */
  canonicalHash: string;
  reason: string;
  /** What the audit log says it is. */
  auditReason: string;
  notes: readonly string[];
  warnings: readonly string[];
  confirmLabel?: string;
  /** The browser session that held it, or `null` when the caller had none. */
  sessionId: string | null;
  commit: StepUpActionInput['commit'];
  admit?: StepUpActionInput['admit'];
  refusedConfirm?: Problem;
  binding?: StepUpActionInput['binding'];
  /** Wrong passwords it will still take. */
  triesLeft: number;
}

/** By held-action id, oldest first. */
const held = new Map<string, HeldStepUp>();

/**
 * What removes each held action when its time is up. A commit can close over
 * what a person typed (a global MCP server's secrets), so an expired one must
 * not wait for the next step-up to be dropped.
 */
const expiries = new Map<string, ReturnType<typeof setTimeout>>();

/** Drop one held action and its timer. */
function drop(heldActionId: string, discard = true): void {
  const entry = held.get(heldActionId);
  const expiry = expiries.get(heldActionId);
  if (expiry !== undefined) clearTimeout(expiry);
  expiries.delete(heldActionId);
  held.delete(heldActionId);
  if (discard && entry?.onDiscard) {
    try {
      entry.onDiscard();
    } catch (error) {
      logger.warn('[StepUp] Could not release a discarded action', logError(error));
    }
  }
}

/**
 * The canonical hash of one action: its kind, target and input, through the
 * same canonical JSON hash approvals are bound with.
 *
 * @param action - The action's kind, target and input.
 * @throws ApprovalInputNotBindableError when the input is not plain JSON.
 */
export function stepUpActionHash(
  action: Pick<StepUpActionInput, 'kind' | 'target' | 'input'>
): string {
  return hashApprovalInput({
    t: LOCAL_STEP_UP_STATEMENT_TYPE,
    kind: action.kind,
    target: action.target,
    input: action.input,
  });
}

/** Drop what expired, and the live one this same browser held for the same action. */
function prune(now: number, sessionId: string | null, canonicalHash: string): void {
  for (const [id, entry] of held) {
    const { statement } = entry;
    const sameAction = entry.sessionId === sessionId && entry.canonicalHash === canonicalHash;
    if (sameAction || now >= Date.parse(statement.expiresAt)) drop(id);
  }
}

/**
 * Hold an action until a step-up passes. Holding the same action again from
 * the same browser replaces the one before.
 *
 * @param action - What to hold. See {@link StepUpActionInput}.
 * @param sessionId - The browser session asking, or `null`.
 * @param now - The current time, for tests.
 * @returns The statement it is bound to.
 * @throws HeldStepUpCapacityError when the browser or shared pool is full.
 * @throws ApprovalInputNotBindableError when the input is not plain JSON, so
 *   nothing is held that its hash would not really bind.
 */
export function holdStepUp(
  action: StepUpActionInput,
  sessionId: string | null,
  now = Date.now()
): LocalStepUpStatementV1 {
  // Still validate the input even when a stored request supplies its own binding.
  const canonicalHash = stepUpActionHash(action);
  const inputSha256 = action.binding?.hash ?? canonicalHash;
  if (!/^[0-9a-f]{64}$/.test(inputSha256)) throw new Error('Step-up binding must be SHA-256');
  // Expiration may free space; a new request never evicts a live confirmation,
  // including a duplicate from the same browser when that browser is full.
  for (const [id, entry] of held) {
    if (now >= Date.parse(entry.statement.expiresAt)) drop(id);
  }
  const ownCount = [...held.values()].filter((entry) => entry.sessionId === sessionId).length;
  if (ownCount >= MAX_HELD_STEP_UPS_PER_SESSION || held.size >= MAX_HELD_STEP_UPS)
    throw new HeldStepUpCapacityError();
  prune(now, sessionId, canonicalHash);
  const statement: LocalStepUpStatementV1 = {
    t: LOCAL_STEP_UP_STATEMENT_TYPE,
    purpose: 'step-up',
    heldActionId: ulid(),
    kind: action.kind,
    target: action.target,
    inputSha256,
    nonce: randomBytes(32).toString('base64url'),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + STEP_UP_TTL_MS).toISOString(),
  };
  held.set(statement.heldActionId, {
    statement,
    canonicalHash,
    reason: action.reason,
    auditReason: action.auditReason ?? action.reason,
    notes: action.notes ?? [],
    warnings: action.warnings ?? [],
    ...(action.confirmLabel ? { confirmLabel: action.confirmLabel } : {}),
    sessionId,
    commit: action.commit,
    ...(action.admit ? { admit: action.admit } : {}),
    ...(action.refusedConfirm ? { refusedConfirm: action.refusedConfirm } : {}),
    onDiscard: action.onDiscard,
    ...(action.binding ? { binding: { ...action.binding } } : {}),
    triesLeft: STEP_UP_MAX_PASSWORD_TRIES,
  });
  const expiry = setTimeout(() => drop(statement.heldActionId), STEP_UP_TTL_MS);
  expiry.unref?.();
  expiries.set(statement.heldActionId, expiry);
  return statement;
}

/**
 * Whether the confirming request passes a held action's own bars
 * ({@link StepUpActionInput.admit}), checked before anything about the hold:
 * not its time, its browser or its use. An id with no hold, or a hold with no
 * bars of its own, admits, and the hold's own checks answer as they did.
 *
 * @param heldActionId - The id the caller named.
 * @param confirming - The confirming request.
 */
export function admitsConfirm(heldActionId: string, confirming: RequestFacts): boolean {
  const admit = held.get(heldActionId)?.admit;
  return admit === undefined || admit(confirming) === undefined;
}

/**
 * What a confirm its hold's own bars refused may answer besides a missing hold
 * ({@link StepUpActionInput.refusedConfirm}): only for the caller bar, and only to the browser
 * session that asked, so nobody else learns that a hold is there.
 *
 * @param heldActionId - The id the caller named.
 * @param confirming - The confirming request, which {@link admitsConfirm} refused.
 */
export function refusedConfirmOf(
  heldActionId: string,
  confirming: RequestFacts
): Problem | undefined {
  const entry = peekHeldStepUp(heldActionId);
  if (!entry || entry.sessionId !== (confirming.user?.sessionId ?? null)) return undefined;
  return entry.admit?.(confirming) === 'caller-bar' ? entry.refusedConfirm : undefined;
}

/**
 * A held action, while it is still live, without using it.
 *
 * @param heldActionId - Its id.
 * @param now - The current time, for tests.
 */
export function peekHeldStepUp(heldActionId: string, now = Date.now()): HeldStepUp | undefined {
  const entry = held.get(heldActionId);
  if (!entry) return undefined;
  if (now >= Date.parse(entry.statement.expiresAt)) {
    drop(heldActionId);
    return undefined;
  }
  return entry;
}

/**
 * Take a held action out to commit it: after this it can never be confirmed
 * again, whatever its commit does.
 *
 * @param heldActionId - Its id.
 * @param now - The current time, for tests.
 */
export function takeHeldStepUp(heldActionId: string, now = Date.now()): HeldStepUp | undefined {
  const entry = peekHeldStepUp(heldActionId, now);
  drop(heldActionId, false);
  return entry;
}

/**
 * Count one wrong password against a held action, dropping it on the last.
 *
 * @param heldActionId - Its id.
 * @returns The wrong passwords it will still take; `0` means it is gone.
 */
export function spendStepUpTry(heldActionId: string): number {
  const entry = held.get(heldActionId);
  if (!entry) return 0;
  entry.triesLeft -= 1;
  if (entry.triesLeft <= 0) drop(heldActionId);
  return Math.max(0, entry.triesLeft);
}

/**
 * Drop a held action without running it: a cancel.
 *
 * @param heldActionId - Its id.
 */
export function cancelHeldStepUp(heldActionId: string): void {
  drop(heldActionId);
}

/**
 * A local step-up statement, or `null` for anything else, the relay's
 * approval statement included.
 *
 * @param value - What claims to be one.
 */
export function parseLocalStepUpStatement(value: unknown): LocalStepUpStatementV1 | null {
  const parsed = LocalStepUpStatementV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Forget every held action.
 *
 * @internal Tests only.
 */
export function resetHeldStepUpsForTests(): void {
  for (const heldActionId of [...held.keys()]) drop(heldActionId);
}
