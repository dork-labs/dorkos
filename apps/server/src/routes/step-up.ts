/**
 * `/api/step-up/:heldActionId`: read, confirm or cancel an action a guarded
 * route held for a "Confirm it's you" step-up (DOR-3234,
 * `routes/step-up-guard.ts`).
 *
 * - `GET` reads the held action as the sheet shows it: the server's own
 *   sentence about what will run, and how it may be confirmed from here.
 * - `POST /password` confirms it with the owner's password, and only then
 *   runs it, answering with the action's own status and body.
 * - `POST /change-password` is for an owner whose password is shorter than
 *   the minimum: the current one is checked first, replaced, and then the
 *   action runs.
 * - `DELETE` cancels it. Nothing ran, so nothing changes.
 *
 * The caller names a held action and nothing else: what runs, and its hash,
 * were fixed when the route held it. Every write needs:
 *
 * - **The app's own page:** an `Origin` header that is exactly one of this
 *   server's own origins, port included, and no `Sec-Fetch-Site` but
 *   `same-origin`.
 * - **A person, not a program:** no agent identity, no approval token and no
 *   program credential (`lib/http/program-credential.ts`). A tunnel's Basic
 *   auth is not one.
 * - **The browser that asked:** the session that held the action.
 * - **A connection the password may cross:** this computer, or an encrypted
 *   connection from another device. Never plain `http` from another device.
 *
 * Wrong passwords count against the held action (it is dropped after
 * `STEP_UP_MAX_PASSWORD_TRIES`, five) and against the owner's one global
 * throttle (`owner-password.ts`). Every confirm is written to Activity; the
 * password never is.
 *
 * @module routes/step-up
 */
import { Hono, type Context } from 'hono';

import {
  PAGE_STAMP_HEADER,
  StepUpChangePasswordBodySchema,
  StepUpPasswordBodySchema,
  type HeldStepUpView,
  type StepUpConfirmedBody,
  type StepUpExtensionRisk,
  type StepUpPasswordUnavailable,
  type StepUpRefusalCode,
  type StepUpStaleConfirm,
} from '@dorkos/shared/step-up';
import { sanitizeIdentity } from '@dorkos/shared/untrusted-text';

import type { ApiEnv } from '../http/api-chain.js';
import { problem, readJsonBody, type ProblemStatus } from '@dorkos/http-kit';
import { honoRequestFacts, type RequestFacts } from '../http/request-facts.js';
import { raiseRemoteStepUpFailure } from '../services/notifications/emitters/remote-step-up.js';
import { logger } from '../lib/logger.js';
import {
  clearRemotePasswordFailures,
  noteRemotePasswordFailure,
} from '../services/core/auth/step-up/remote-password-failures.js';
import { requestCodeForHash } from '../services/core/auth/step-up/request-code.js';
import { resolveTrustedOrigins } from '../lib/trusted-origins.js';
import { presentsProgram } from '../lib/caller-authority.js';
import { recordAudit } from '../services/audit/audit-trail.js';
import { currentStepUpExtensionRisks } from '../services/extensions/step-up/step-up-extension-risk.js';
import { pageStampsEnforced, staleConfirm } from '../services/extensions/step-up/page-stamp.js';
import {
  stepUpRiskLedger,
  type StepUpRiskLedger,
} from '../services/extensions/step-up/step-up-risk-ledger.js';
import { remoteAnswerDevice } from '../services/core/auth/sessions/remote-answer-device.js';
import { signInStartedAt } from '../services/core/auth/sessions/signed-in-devices.js';
import { getAuth, readOwnerAccount } from '../services/core/auth/index.js';
import { isAtThisComputer, isOnEncryptedConnection } from '../services/core/auth/gate-policy.js';
import {
  checkOwnerPassword,
  ownerPasswordMinLength,
  ownerPasswordRetryAfterMs,
  type OwnerPasswordCheck,
} from '../services/core/auth/owner-password.js';
import {
  cancelHeldStepUp,
  admitsConfirm,
  peekHeldStepUp,
  spendStepUpTry,
  takeHeldStepUp,
  type HeldStepUp,
} from '../services/core/auth/step-up/step-up-holds.js';

/** The longest password Better Auth stores. */
const MAX_PASSWORD_LENGTH = 128;

/**
 * What a page from before 0.141.0 shows when it is too old to confirm from
 * (DOR-5086). Its sheet shows a refused read's own words; this one says how out.
 * Since 0.141, remove in 0.143 with `fromOlderPage` (DOR-5089).
 */
const OLDER_PAGE_RELOAD_ERROR = 'DorkOS changed after this page opened. Reload it, then try again.';

/** What the routes read, injectable for tests. */
export interface StepUpRouteDeps {
  /** The install owner's id, or `null`. */
  ownerId: () => string | null;
  /** The owner's password check, with its global throttle. */
  checkPassword: (password: string | undefined) => Promise<OwnerPasswordCheck>;
  /** The shortest password a step-up accepts. */
  minPasswordLength: () => Promise<number>;
  /** Replace the owner's password. */
  setOwnerPassword: (ownerId: string, password: string) => Promise<void>;
  /** This server's own browser origins. */
  trustedOrigins: () => readonly string[];
  /** The loaded extensions that keep step-up off; none when absent. */
  extensionRisks?: () => readonly StepUpExtensionRisk[];
  /** Remembers when a risk cleared, so a browser that loaded it stays refused; none when absent. */
  riskLedger?: Pick<StepUpRiskLedger, 'note' | 'mayHoldRiskyCode'>;
  /** When a browser session started, in ms, or null when unknown. */
  sessionStartedAt?: (userId: string, sessionId: string) => Promise<number | null>;
  /** Whether confirms must carry a page stamp (DOR-5026); not when absent. */
  pageStampsEnforced?: () => boolean;
  /** Raise one notice when a remote hold takes its last wrong password. */
  remoteFailure?: (entry: HeldStepUp, facts: RequestFacts) => Promise<void>;
}

/** The live owner's password, replaced through Better Auth's own hasher. */
async function setLiveOwnerPassword(ownerId: string, password: string): Promise<void> {
  const auth = getAuth();
  if (!auth) throw new Error('Auth is not initialized');
  const context = await auth.$context;
  await context.internalAdapter.updatePassword(ownerId, await context.password.hash(password));
}

const liveDeps: StepUpRouteDeps = {
  remoteFailure: raiseRemoteStepUpFailure,
  ownerId: () => readOwnerAccount()?.id ?? null,
  checkPassword: (password) => checkOwnerPassword(password),
  minPasswordLength: ownerPasswordMinLength,
  setOwnerPassword: setLiveOwnerPassword,
  trustedOrigins: () => resolveTrustedOrigins(),
  extensionRisks: currentStepUpExtensionRisks,
  // Read through each call: startup swaps in the ledger kept on disk.
  riskLedger: {
    note: (riskCount, now) => stepUpRiskLedger().note(riskCount, now),
    mayHoldRiskyCode: (startedAt) => stepUpRiskLedger().mayHoldRiskyCode(startedAt),
  },
  sessionStartedAt: async (userId, sessionId) => {
    const auth = getAuth();
    return auth ? signInStartedAt(auth, userId, sessionId) : null;
  },
  pageStampsEnforced,
};

/**
 * Whether a password may cross this request's connection: at this computer,
 * or encrypted from another device. Never plain `http` from another device.
 */
function passwordMayCross(facts: RequestFacts): boolean {
  return isAtThisComputer(facts) || isOnEncryptedConnection(facts);
}

/**
 * The sentence for each refusal, and its status where it differs from the
 * code's own: an unknown or spent held action is `404`.
 */
const REFUSALS: Record<StepUpRefusalCode, { detail: string; status?: ProblemStatus }> = {
  expired: { detail: 'That took too long. Nothing changed.', status: 404 },
  wrong_password: { detail: 'That’s not your DorkOS password.' },
  too_many_tries: { detail: 'Too many wrong passwords. Nothing changed.' },
  rate_limited: { detail: 'Too many wrong passwords. Try again in a few minutes.' },
  password_too_short: { detail: 'Your password is too short. Choose a longer one to go on.' },
  invalid_request: { detail: 'Choose a longer password.' },
  no_password: { detail: 'Set a password for this computer’s owner first.' },
  insecure_connection: { detail: 'Confirm this on the computer running DorkOS.' },
  extension_risk: {
    detail: 'Confirming is off while a mini app can be edited by an agent. Nothing changed.',
  },
  stale_sign_in: {
    detail: 'Something changed after you signed in. Sign in again, then try once more.',
  },
  stale_page: { detail: 'This page opened before a change. Reload it, then try again.' },
  person_only: { detail: 'Only you can confirm this, in the DorkOS app.' },
  held_by_another_browser: { detail: 'Confirm this in the window that asked.' },
  precondition_failed: {
    detail: 'That confirmation was for a different request. Confirm this one.',
  },
};

/** The refusal code for each reason the password can't be used here. */
const UNAVAILABLE_CODE = {
  'insecure-connection': 'insecure_connection',
  'no-password': 'no_password',
  'extension-risk': 'extension_risk',
  'stale-sign-in': 'stale_sign_in',
  'stale-page': 'stale_page',
} as const satisfies Record<StepUpPasswordUnavailable, StepUpRefusalCode>;

/**
 * Why confirming is off, naming the mini app and the way out (DOR-4906).
 * The names are the app author's, so each is cleaned to one short line and
 * set off in quotes: it can never read as a sentence DorkOS wrote.
 *
 * @param risks - The loaded mini apps that keep step-up off; at least one.
 */
export function extensionRiskError(risks: readonly StepUpExtensionRisk[]): string {
  const [risk] = risks;
  if (!risk) return REFUSALS.extension_risk.detail;
  const name = quoted(risk.name) ?? quoted(risk.id) ?? 'A mini app';
  if (risks.length > 1) {
    return `${name} and ${risks.length - 1} more need review. Open Settings → Extensions.`;
  }
  return risk.reason === 'agent-folder'
    ? `${quoted(risk.agentName ?? '') ?? 'An agent'} can edit ${name}. Move or remove it in Settings → Extensions.`
    : `${name} changed. Review it in Settings → Extensions, or remove it.`;
}

/** An author's name cleaned to one line of at most 40 characters, in quotes; none when empty. */
function quoted(raw: string): string | undefined {
  const clean = sanitizeIdentity(raw, 40);
  return clean === undefined ? undefined : `“${clean}”`;
}

/**
 * Build the routes mounted at `/api/step-up`.
 *
 * @param deps - Seams for tests; the live owner and password check by default.
 */
export function createStepUpRoutes(deps: StepUpRouteDeps = liveDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  function refuse(
    c: Context<ApiEnv>,
    code: StepUpRefusalCode,
    extensions: Readonly<Record<string, unknown>> = {},
    retryAfterMs?: number,
    detail: string = REFUSALS[code].detail
  ): Response {
    const { status } = REFUSALS[code];
    return problem(c, code, {
      detail,
      ...(status === undefined ? {} : { status }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      extensions,
    });
  }

  /** Record one confirm, never with the password. */
  async function audit(
    c: Context<ApiEnv>,
    entry: HeldStepUp,
    outcome: 'ok' | 'refused' | 'failed',
    reason: string
  ): Promise<void> {
    const from = (await remoteAnswerDevice(honoRequestFacts(c)))?.label;
    const confirmed = outcome === 'ok' || reason.startsWith('not-applied-');
    const summary =
      reason === 'different-request'
        ? 'A confirmation for another request was refused. Nothing changed.'
        : reason === 'too-many-tries'
          ? `Confirm it’s you failed 5 times${from ? ` from ${from}` : ''}. Nothing was allowed.`
          : outcome === 'ok'
            ? `Confirmed it was them: ${entry.reason}`
            : confirmed
              ? `It was them, but nothing changed (${reason}): ${entry.reason}`
              : `A step-up was refused (${reason}): ${entry.reason}`;
    recordAudit({
      action: 'step-up.confirm',
      operation: 'modify',
      outcome,
      ...(outcome === 'ok' ? {} : { error: reason }),
      target: { type: 'step-up', id: entry.statement.kind },
      summary: `${summary}${from && reason !== 'too-many-tries' ? ` · from ${from}` : ''}${confirmed ? ' · confirmed with password' : ''} · Request ${requestCodeForHash(entry.statement.inputSha256)}`,
      source: { surface: 'app' },
    });
  }

  /** Record that the owner's password was replaced, never with either password. */
  function auditPasswordChanged(entry: HeldStepUp): void {
    recordAudit({
      action: 'step-up.password-changed',
      operation: 'modify',
      outcome: 'ok',
      target: { type: 'owner-password', id: 'owner' },
      summary: `The owner chose a longer password before confirming: ${entry.reason} · Request ${requestCodeForHash(entry.statement.inputSha256)}`,
      source: { surface: 'app' },
    });
  }

  /**
   * The caller's refusal, when it is not a person in this server's own page,
   * or `undefined`. A read needs no `Origin` (a same-origin `GET` sends none).
   */
  function refuseCaller(c: Context<ApiEnv>, write: boolean): Response | undefined {
    const facts = honoRequestFacts(c);
    const program = presentsProgram(facts);
    const origin = facts.headers.origin;
    const site = facts.headers['sec-fetch-site'];
    const ownPage =
      (origin === undefined ? !write : deps.trustedOrigins().includes(origin)) &&
      (site === undefined || site === 'same-origin');
    if (program || !ownPage) return refuse(c, 'person_only');
    return undefined;
  }

  /**
   * The live held action this caller held, or the refusal. On a confirm, the
   * held call's own bars run first and a refusal reads as no hold, leaving it
   * held (DOR-4978). A read of the sheet or a cancel runs nothing and grants
   * nothing, so it skips them.
   */
  function heldOrRefusal(c: Context<ApiEnv>, confirming = false): HeldStepUp | Response {
    const id = c.req.param('heldActionId') ?? '';
    if (confirming && !admitsConfirm(id, honoRequestFacts(c))) return refuse(c, 'expired');
    const entry = peekHeldStepUp(id);
    if (!entry) return refuse(c, 'expired');
    const sessionId = honoRequestFacts(c).user?.sessionId ?? null;
    if (entry.sessionId !== sessionId) return refuse(c, 'held_by_another_browser');
    return entry;
  }

  /**
   * Why this caller may not confirm by password, if it may not, with the mini
   * apps that are why. `risks` is never empty for `extension-risk`, so a
   * refusal always names what blocks it (DOR-5086).
   */
  async function passwordUnavailable(c: Context<ApiEnv>): Promise<{
    unavailable?: StepUpPasswordUnavailable;
    risks: readonly StepUpExtensionRisk[];
  }> {
    if (!passwordMayCross(honoRequestFacts(c)))
      return { unavailable: 'insecure-connection', risks: [] };
    if (!deps.ownerId()) return { unavailable: 'no-password', risks: [] };
    // Code an agent can rewrite runs in the app's page: it could draw a
    // look-alike sheet and read the password (Security, Must 3).
    const risks = blockedBy();
    if (risks.length > 0) return { unavailable: 'extension-risk', risks };
    // Its code may still run in a page this browser opened before the risk
    // cleared, since nothing reloads that page (Security, M1 on #3401).
    const stale = await mayHoldRiskyCode(c);
    return stale ? { unavailable: stale, risks: [] } : { risks: [] };
  }

  /** The loaded extensions that keep step-up off, read fresh and noted on each request. */
  function blockedBy(): readonly StepUpExtensionRisk[] {
    const risks = deps.extensionRisks?.() ?? [];
    deps.riskLedger?.note(risks.length);
    return risks;
  }

  /**
   * Whether this browser session, or the page asking, started before a risky
   * mini app's risk cleared, and which. The session's start comes from the
   * server's records, the page's from a stamp only the server can sign (DOR-5026).
   */
  async function mayHoldRiskyCode(c: Context<ApiEnv>): Promise<StepUpStaleConfirm | undefined> {
    if (!deps.riskLedger) return undefined;
    const facts = honoRequestFacts(c);
    const user = facts.user;
    const startedAt =
      user?.sessionId && deps.sessionStartedAt
        ? await deps.sessionStartedAt(user.userId, user.sessionId).catch(() => null)
        : null;
    return staleConfirm({
      ledger: deps.riskLedger,
      enforced: deps.pageStampsEnforced?.() ?? false,
      stamp: facts.headers[PAGE_STAMP_HEADER],
      cookie: facts.headers.cookie,
      sessionStartedAt: startedAt,
    });
  }

  /**
   * Whether the asking page is from before the named stale reasons (DOR-5086):
   * every page this server sends carries a stamp, and such a page sends it on
   * each step-up call. A page left open across the update has none, and its
   * code reads only `extension-risk`. So it is answered in that shape, with
   * `stale` naming the reason beside it: a refused confirm, and a
   * `stale-sign-in` read, whose "Sign in again" signs in in place. Its read
   * when the page itself is too old (`stale-page`) is refused instead, with
   * words that say reload, since that sign-in alone never clears it. A script
   * sends none either, and gets the same. None of it lets anything confirm.
   *
   * Since 0.141, remove in 0.143 (DOR-5089), once no supported page needs it.
   */
  function fromOlderPage(c: Context<ApiEnv>): boolean {
    return honoRequestFacts(c).headers[PAGE_STAMP_HEADER] === undefined;
  }

  /**
   * The refusal a page from before 0.141.0 reads ({@link fromOlderPage}): the
   * old `{ error, code: 'extension-risk' }` body, the only one its code ends
   * the sheet on, with `stale` beside it. Deliberately not a problem document,
   * which that page can't read; every other caller gets one.
   *
   * Since 0.141, remove in 0.143 with `fromOlderPage` (DOR-5089).
   */
  function olderPageRefusal(
    c: Context<ApiEnv>,
    error: string,
    stale: StepUpStaleConfirm,
    withBlockedBy: boolean
  ): Response {
    return c.json(
      // eslint-disable-next-line problem-only/no-error-body -- the 0.140.1 page reads this shape; removed with `fromOlderPage` at 0.143 (DOR-5089).
      { error, code: 'extension-risk', ...(withBlockedBy ? { blockedBy: [] } : {}), stale },
      409
    );
  }

  /** The refusal for `unavailable`, naming the extensions when they are why. */
  function refuseUnavailable(
    c: Context<ApiEnv>,
    unavailable: StepUpPasswordUnavailable,
    risks: readonly StepUpExtensionRisk[]
  ): Response {
    const code = UNAVAILABLE_CODE[unavailable];
    if (unavailable === 'stale-sign-in' || unavailable === 'stale-page') {
      if (fromOlderPage(c)) return olderPageRefusal(c, REFUSALS[code].detail, unavailable, true);
      return refuse(c, code, { stale: unavailable });
    }
    if (unavailable !== 'extension-risk') return refuse(c, code);
    return refuse(c, code, { blockedBy: risks }, undefined, extensionRiskError(risks));
  }

  /**
   * Check a password against the owner's for one held action, counting a
   * wrong one against it. `undefined` once it matched.
   */
  async function refusePassword(
    c: Context<ApiEnv>,
    entry: HeldStepUp,
    password: string | undefined
  ): Promise<Response | undefined> {
    const check = await deps.checkPassword(password);
    const facts = honoRequestFacts(c);
    if (check === 'ok') {
      if (entry.sessionId && !isAtThisComputer(facts)) clearRemotePasswordFailures(entry.sessionId);
      return undefined;
    }
    if (check === 'too-many-attempts') {
      await audit(c, entry, 'refused', check);
      // `retryAfterMs` also sets the `Retry-After` header.
      return refuse(c, 'rate_limited', {}, ownerPasswordRetryAfterMs());
    }
    if (check === 'no-owner' || check === 'no-password') return refuse(c, 'no_password');
    if (check === 'required') {
      return refuse(c, 'invalid_request', {}, undefined, 'Enter your password.');
    }
    // Count before re-reading the hold: cancelling it during a password check
    // cannot hide an actual wrong attempt or reset this device's notice count.
    if (entry.sessionId && !isAtThisComputer(facts) && noteRemotePasswordFailure(entry.sessionId)) {
      void deps.remoteFailure?.(entry, facts).catch(() => {
        logger.error('[StepUp] The remote confirmation notice could not be recorded');
      });
    }
    if (peekHeldStepUp(entry.statement.heldActionId) !== entry) return refuse(c, 'expired');
    const triesLeft = spendStepUpTry(entry.statement.heldActionId);
    await audit(c, entry, 'refused', triesLeft === 0 ? 'too-many-tries' : 'wrong-password');
    if (triesLeft === 0) return refuse(c, 'too_many_tries');
    return refuse(c, 'wrong_password', { triesLeft });
  }

  /** Take the held action and run it: the one place a held action commits. */
  async function commit(c: Context<ApiEnv>, entry: HeldStepUp): Promise<Response> {
    // Taken before it runs, so a second confirm racing this one finds nothing.
    const taken = takeHeldStepUp(entry.statement.heldActionId);
    if (!taken) return refuse(c, 'expired');
    try {
      if (taken.binding && taken.binding.currentHash() !== taken.statement.inputSha256) {
        await audit(c, taken, 'refused', 'different-request');
        return refuse(c, 'precondition_failed');
      }
      const { status, body } = await taken.commit(honoRequestFacts(c));
      // The approvals, tool-approval and extension-decision commits still say
      // a changed request in their own old body (`409 different-request`);
      // it is answered here as every other changed request is (DOR-4979).
      if (status === 409 && (body as { code?: string } | null)?.code === 'different-request') {
        await audit(c, taken, 'refused', 'different-request');
        return refuse(c, 'precondition_failed');
      }
      // The password matched, but a commit that answers 4xx or 5xx wrote nothing,
      // so the row says so rather than "Confirmed" (DOR-3836).
      if (status >= 400) await audit(c, taken, 'refused', `not-applied-${status}`);
      else await audit(c, taken, 'ok', 'confirmed');
      const answer: StepUpConfirmedBody = { ok: true, status, result: body };
      return c.json(answer);
    } catch (error) {
      logger.error('[StepUp] A confirmed action failed to run', {
        kind: taken.statement.kind,
        error: (error as Error).name,
      });
      await audit(c, taken, 'failed', 'commit-failed');
      return problem(c, 'internal_error', { detail: 'That didn’t work. Try again.' });
    }
  }

  router.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  router.get('/:heldActionId', async (c) => {
    const callerRefusal = refuseCaller(c, false);
    if (callerRefusal) return callerRefusal;
    const entry = heldOrRefusal(c);
    if (entry instanceof Response) return entry;
    const { unavailable, risks } = await passwordUnavailable(c);
    const stale =
      unavailable === 'stale-sign-in' || unavailable === 'stale-page' ? unavailable : undefined;
    // A page from before the named reasons, too old to confirm from: its sheet shows a
    // refused read's own words with only Close. A 200 view would show its "Sign in again",
    // which signs in without reloading and lands here again (DOR-5086).
    if (stale === 'stale-page' && fromOlderPage(c)) {
      return olderPageRefusal(c, OLDER_PAGE_RELOAD_ERROR, stale, false);
    }
    // A page from before the named reasons reads only `extension-risk` (see fromOlderPage);
    // only its `stale-sign-in` read gets here.
    const shown = stale && fromOlderPage(c) ? 'extension-risk' : unavailable;
    const view: HeldStepUpView = {
      heldActionId: entry.statement.heldActionId,
      requestCode: requestCodeForHash(entry.statement.inputSha256),
      kind: entry.statement.kind,
      answeringRemotely: !isAtThisComputer(honoRequestFacts(c)),
      reason: entry.reason,
      notes: [...entry.notes],
      ...(entry.warnings.length > 0 ? { warnings: [...entry.warnings] } : {}),
      expiresAt: entry.statement.expiresAt,
      methods: unavailable ? [] : ['password'],
      ...(shown ? { passwordUnavailable: shown } : {}),
      ...(shown === 'extension-risk' ? { blockedBy: [...risks] } : {}),
      ...(stale ? { stale } : {}),
      triesLeft: entry.triesLeft,
    };
    return c.json(view);
  });

  router.post('/:heldActionId/password', async (c) => {
    const callerRefusal = refuseCaller(c, true);
    if (callerRefusal) return callerRefusal;
    const entry = heldOrRefusal(c, true);
    if (entry instanceof Response) return entry;
    const { unavailable, risks } = await passwordUnavailable(c);
    if (unavailable) return refuseUnavailable(c, unavailable, risks);
    const parsed = StepUpPasswordBodySchema.safeParse(readJsonBody(c));
    const password = parsed.success ? parsed.data.password : undefined;
    const passwordRefusal = await refusePassword(c, entry, password);
    if (passwordRefusal) return passwordRefusal;
    // It matched, but a password this short is too easy to guess offline:
    // keep the action held and offer change-and-confirm instead.
    const minLength = await deps.minPasswordLength();
    if ((password ?? '').length < minLength) {
      await audit(c, entry, 'refused', 'password-too-short');
      return refuse(c, 'password_too_short', { minLength });
    }
    return commit(c, entry);
  });

  router.post('/:heldActionId/change-password', async (c) => {
    const callerRefusal = refuseCaller(c, true);
    if (callerRefusal) return callerRefusal;
    const entry = heldOrRefusal(c, true);
    if (entry instanceof Response) return entry;
    const { unavailable, risks } = await passwordUnavailable(c);
    if (unavailable) return refuseUnavailable(c, unavailable, risks);
    const parsed = StepUpChangePasswordBodySchema.safeParse(readJsonBody(c));
    if (!parsed.success) {
      return refuse(c, 'invalid_request', {}, undefined, 'Enter your password.');
    }
    const { currentPassword, newPassword } = parsed.data;
    const passwordRefusal = await refusePassword(c, entry, currentPassword);
    if (passwordRefusal) return passwordRefusal;
    const minLength = await deps.minPasswordLength();
    if (newPassword.length < minLength || newPassword.length > MAX_PASSWORD_LENGTH) {
      return refuse(c, 'invalid_request', { minLength });
    }
    const ownerId = deps.ownerId();
    if (!ownerId) return refuse(c, 'no_password');
    if (peekHeldStepUp(entry.statement.heldActionId) !== entry) return refuse(c, 'expired');
    if (entry.binding && entry.binding.currentHash() !== entry.statement.inputSha256) {
      cancelHeldStepUp(entry.statement.heldActionId);
      await audit(c, entry, 'refused', 'different-request');
      return refuse(c, 'precondition_failed');
    }
    await deps.setOwnerPassword(ownerId, newPassword);
    logger.info('[StepUp] The owner chose a longer password before confirming');
    auditPasswordChanged(entry);
    return commit(c, entry);
  });

  router.delete('/:heldActionId', (c) => {
    const callerRefusal = refuseCaller(c, true);
    if (callerRefusal) return callerRefusal;
    const entry = heldOrRefusal(c);
    if (entry instanceof Response) return entry;
    cancelHeldStepUp(entry.statement.heldActionId);
    return c.body(null, 204);
  });

  return router;
}
