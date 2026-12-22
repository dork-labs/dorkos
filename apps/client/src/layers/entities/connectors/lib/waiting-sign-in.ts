/**
 * The sign-in this browser started and has not seen end (DOR-5708).
 *
 * The page that finishes connecting an account links back to plain
 * Connections (`connectReturnTo`): the service keeps that link to a known
 * route with nothing after it, so it cannot carry the sign-in's id. Without
 * the id nothing asks about the sign-in again, and an account the person
 * finished connecting expired unrecorded. So a start remembers its id here,
 * and Connections puts it back in its address, which is the path a reloaded
 * page already takes.
 *
 * `localStorage`, not `sessionStorage`: in a browser the way back opens in a
 * new tab. One sign-in at a time, the latest; each is forgotten once it ends
 * or its time runs out. Best-effort: storage that fails costs only the
 * automatic return.
 *
 * @module entities/connectors/lib/waiting-sign-in
 */

/** The `localStorage` key the waiting sign-in lives under. */
const WAITING_SIGN_IN_KEY = 'dorkos:connections:waiting-sign-in';

interface WaitingSignIn {
  flowId: string;
  expiresAt: string;
}

/**
 * Remember a sign-in that has just started.
 *
 * @param flowId - The sign-in's id.
 * @param expiresAt - When it runs out, as an ISO timestamp.
 */
export function rememberWaitingSignIn(flowId: string, expiresAt: string): void {
  try {
    const value: WaitingSignIn = { flowId, expiresAt };
    localStorage.setItem(WAITING_SIGN_IN_KEY, JSON.stringify(value));
  } catch {
    // No storage: the person reopens the sign-in from Connections instead.
  }
}

/**
 * Forget the waiting sign-in.
 *
 * @param flowId - Forget only this one; another started since stays.
 *   Omit to forget whichever is waiting.
 */
export function forgetWaitingSignIn(flowId?: string): void {
  try {
    if (flowId !== undefined && readStored()?.flowId !== flowId) return;
    localStorage.removeItem(WAITING_SIGN_IN_KEY);
  } catch {
    // Nothing stored, or no storage.
  }
}

/**
 * The id of the sign-in still waiting, or `null` when none is or its time ran out.
 *
 * @param now - The current time in milliseconds; tests pin it.
 */
export function readWaitingSignIn(now = Date.now()): string | null {
  const stored = readStored();
  if (!stored) return null;
  if (!(Date.parse(stored.expiresAt) > now)) {
    forgetWaitingSignIn(stored.flowId);
    return null;
  }
  return stored.flowId;
}

function readStored(): WaitingSignIn | null {
  try {
    const raw = localStorage.getItem(WAITING_SIGN_IN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WaitingSignIn>;
    return typeof parsed.flowId === 'string' && typeof parsed.expiresAt === 'string'
      ? { flowId: parsed.flowId, expiresAt: parsed.expiresAt }
      : null;
  } catch {
    return null;
  }
}
