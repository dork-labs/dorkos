/**
 * The audit trail as the rest of the server reaches it: one process-wide handle,
 * set once at startup (spec `audit-trail`).
 *
 * Choke points deep in the server (the MCP tool gate, config writes, the
 * marketplace transaction, auth hooks) cannot be handed an `AuditLog` through
 * every caller in between, so they reach it here, the same way the tier gate is
 * reached through `initCapabilityTierGate`. Before {@link initAuditTrail} runs —
 * a unit test that never sets one up, a script — {@link recordAudit} records
 * nothing and returns `undefined`, so no caller needs a guard.
 *
 * {@link recordAudit} fills in who acted and where from the current
 * `services/record/audit/audit-context.ts` scope, falling back to DorkOS itself when there is
 * none; a caller that knows better passes `actor` and `source` explicitly.
 *
 * @module services/record/audit/audit-trail
 */
import type {
  AuditActor,
  AuditEvent,
  AuditSource,
  AuditSurface,
} from '@dorkos/shared/audit-schemas';
import { currentAuditActor, runWithAuditActor, type AuditActorContext } from './audit-context.js';
import type { AccountIds } from './account-ids.js';
import type { AuditInput, AuditLog } from './audit-log.js';

/** The log and the id resolver, as wired at startup. */
export interface AuditTrail {
  /** The audit log. */
  log: AuditLog;
  /** The account-id resolver. */
  accounts: AccountIds;
}

let active: AuditTrail | undefined;

/**
 * Make the audit trail reachable server-wide. Called once at startup.
 *
 * @param trail - The log and the id resolver.
 */
export function initAuditTrail(trail: AuditTrail): void {
  active = trail;
}

/**
 * Forget the audit trail: a command that opened the database for one write is
 * done with it (`lib/command-line/run-settings-command.ts`), or a test is.
 */
export function resetAuditTrail(): void {
  active = undefined;
}

/** The audit trail, or `undefined` before {@link initAuditTrail}. */
export function auditTrail(): AuditTrail | undefined {
  return active;
}

/**
 * The person who made a decision, as the audit trail names them: the
 * signed-in account that decided, else the person whose request this is,
 * else this install's person (with no sign-in, the one person here).
 *
 * @param decidedByUserId - The account that decided, when login is on.
 * @returns A person actor.
 */
export function personWhoDecided(decidedByUserId?: string): AuditActor {
  const accounts = active?.accounts;
  if (decidedByUserId) {
    const known = accounts?.forUser(decidedByUserId);
    // `forUser` says "Person" for an account whose name it cannot read.
    return known && known.name !== UNNAMED_PERSON
      ? known
      : { accountId: decidedByUserId, kind: 'person', name: 'a signed-in person' };
  }
  const scoped = currentAuditActor()?.actor;
  if (scoped?.kind === 'person') return scoped;
  return {
    accountId: accounts?.installAccountId() ?? 'install',
    kind: 'person',
    name: 'the owner',
  };
}

/** What `AccountIds.forUser` names an account it knows only by id. */
const UNNAMED_PERSON = 'Person';

/** What a caller of {@link recordAudit} supplies; who and where default from scope. */
export type RecordAuditInput = Omit<AuditInput, 'actor' | 'source'> & {
  /** Who acted; defaults to the current scope's actor, else DorkOS. */
  actor?: AuditInput['actor'];
  /** Where; defaults to the current scope's surface and session, else `system`. */
  source?: AuditSource;
};

/**
 * Record one audit event, taking who and where from the current scope.
 *
 * @param input - What happened.
 * @returns The stored event, or `undefined` when there is no trail or the write failed.
 */
export function recordAudit(input: RecordAuditInput): AuditEvent | undefined {
  if (!active) return undefined;
  const scope = currentAuditActor();
  const { actor, source, ...rest } = input;
  return active.log.record({
    ...rest,
    actor: actor ?? scope?.actor ?? active.accounts.system(),
    source: source ?? {
      surface: scope?.surface ?? 'system',
      ...(scope?.sessionId ? { sessionId: scope.sessionId } : {}),
      ...scope?.viaComputer,
    },
    ...((input.credential ?? scope?.credential)
      ? { credential: input.credential ?? scope?.credential }
      : {}),
  });
}

/**
 * Run `fn` as the named agent, so whatever it records names the agent rather
 * than whoever's scope it was called from.
 *
 * An IN-SESSION call with no identity (the session is not tied to an agent, or
 * its token could not be minted) still runs as an agent: it is named
 * `unidentified`, never the person, because the scope it would otherwise
 * inherit is the person whose message started the turn. Anywhere else, with
 * no identity, `fn` runs in the scope it already had (a request's own caller).
 *
 * @param identity - The calling agent, if one was resolved.
 * @param sessionId - The session the call came from, if any.
 * @param fn - The work.
 * @param opts - `inSession` when the call came through the in-session server; `surface` when
 *   the server knows the agent's call came through another door than its MCP tools.
 * @returns Whatever `fn` returns.
 */
export function runAsAgent<T>(
  identity: { agentPath: string; displayName: string } | undefined,
  sessionId: string | undefined,
  fn: () => T,
  opts: {
    inSession?: boolean;
    surface?: AuditSurface;
    viaComputer?: AuditActorContext['viaComputer'];
  } = {}
): T {
  if (!active || (!identity && !opts.inSession)) return fn();
  // A scope opened inside a call from an agent computer keeps naming that computer (W12).
  const viaComputer = opts.viaComputer ?? currentAuditActor()?.viaComputer;
  return runWithAuditActor(
    {
      actor: active.accounts.forAgentIdentity(identity),
      surface: opts.surface ?? 'mcp',
      ...(sessionId ? { sessionId } : {}),
      ...(viaComputer ? { viaComputer } : {}),
    },
    fn
  );
}
