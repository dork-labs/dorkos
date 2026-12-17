/**
 * `SignInRefresher` — keeps every kept account's sign-in status current.
 *
 * A sign-in can end at the service (a password change, access removed in the
 * person's Google account, a token that could not be renewed) without DorkOS
 * taking part. Nothing about that reaches DorkOS unless it asks, so this asks:
 * every {@link SIGN_IN_REFRESH_INTERVAL_MS}, and when someone opens the
 * Connections page or an account's panel (at most once per
 * {@link SIGN_IN_REFRESH_MIN_GAP_MS}), it lists each way's accounts through
 * {@link ConnectorRegistry.refreshSignIns} and records what the service says.
 *
 * A listing is one cheap read per way, never an app list or an action list,
 * so nothing kept for a way is read or dropped here. A listing that fails
 * leaves its accounts as they were (an outage is not a sign-in that ended) and
 * hands the way to {@link ConnectorProviderBootstrapper.recheckWay}, which
 * checks it again and takes it down only if it still does not answer.
 *
 * Only the sign-in status and when it was checked change. Closing or removing
 * an account the service no longer lists is not this module's job.
 *
 * Sign-ins still waiting at the service (`pendingSignIns`) are checked every
 * {@link PENDING_SIGN_IN_CHECK_INTERVAL_MS} and on every page read, with no
 * gap: a person back from a finished sign-in expects its account (DOR-5708).
 *
 * @module services/connectors/resources/sign-in-refresh
 */
import {
  and,
  connectorAuthenticationFlows,
  connectorProviderInstances,
  eq,
  gt,
  isNotNull,
  type Db,
} from '@dorkos/db';
import { outsideAuditScope, runOutsideAuditScope } from '../../record/audit/audit-context.js';
import { logger } from '../../../lib/logger.js';
import type { ConnectorProviderBootstrapper } from '../bootstrap.js';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import { MANAGED_CLOUD_PROVIDER_TYPE } from '../providers/managed/managed-cloud.js';
import type { ConnectorRegistry } from '../registry.js';
import type { ConnectorAuthenticationFlowService } from './authentication-flow-service.js';

/** How often every way's accounts are listed while nobody is looking. */
export const SIGN_IN_REFRESH_INTERVAL_MS = 15 * 60_000;

/**
 * How often sign-ins still waiting at the service are checked while nobody is
 * looking. A check with none waiting is one local read.
 */
const PENDING_SIGN_IN_CHECK_INTERVAL_MS = 30_000;

/** The least time between two refreshes someone opening a page asks for. */
export const SIGN_IN_REFRESH_MIN_GAP_MS = 60_000;

/**
 * The longest a page read waits for the refresh it asked for before answering
 * with what is recorded; the refresh still finishes and the next read shows it.
 */
export const SIGN_IN_REFRESH_WAIT_MS = 1_500;

/** Construction options for {@link SignInRefresher}. */
export interface SignInRefresherOptions {
  /** Lists every way's accounts and records their sign-in status. */
  registry: Pick<ConnectorRegistry, 'refreshSignIns'>;
  /** Checks again a way whose listing failed. */
  ways: Pick<ConnectorProviderBootstrapper, 'recheckWay'>;
  /** Finishes sign-ins completed away from the app; checked on every page read. */
  pendingSignIns?: Pick<PendingSignInCheck, 'check'>;
  /** Override {@link SIGN_IN_REFRESH_INTERVAL_MS}. */
  intervalMs?: number;
  /** Override {@link SIGN_IN_REFRESH_MIN_GAP_MS}. */
  minGapMs?: number;
  /** Clock in milliseconds; tests pin it. */
  now?: () => number;
}

/** Periodic and on-demand sign-in refresh; see the module docs. */
export class SignInRefresher {
  private readonly _registry: SignInRefresherOptions['registry'];
  private readonly _ways: SignInRefresherOptions['ways'];
  private readonly _pendingSignIns: SignInRefresherOptions['pendingSignIns'];
  private readonly _intervalMs: number;
  private readonly _minGapMs: number;
  private readonly _now: () => number;
  private _timer: ReturnType<typeof setInterval> | undefined;
  private _pendingTimer: ReturnType<typeof setInterval> | undefined;
  private _inFlight: Promise<void> | undefined;
  private _lastStartedAt = Number.NEGATIVE_INFINITY;

  /**
   * Construct the refresher; nothing runs until {@link start} or a refresh.
   *
   * @param opts - The registry, the way re-check, and optional timing overrides.
   */
  constructor(opts: SignInRefresherOptions) {
    this._registry = opts.registry;
    this._ways = opts.ways;
    this._pendingSignIns = opts.pendingSignIns;
    this._intervalMs = opts.intervalMs ?? SIGN_IN_REFRESH_INTERVAL_MS;
    this._minGapMs = opts.minGapMs ?? SIGN_IN_REFRESH_MIN_GAP_MS;
    this._now = opts.now ?? Date.now;
  }

  /**
   * Refresh every {@link SIGN_IN_REFRESH_INTERVAL_MS}, and check waiting
   * sign-ins every {@link PENDING_SIGN_IN_CHECK_INTERVAL_MS}, until {@link stop}.
   * Idempotent.
   */
  start(): void {
    if (this._timer) return;
    this._timer = setInterval(
      outsideAuditScope(() => void this.refresh()),
      this._intervalMs
    );
    this._timer.unref();
    const pendingSignIns = this._pendingSignIns;
    if (!pendingSignIns) return;
    this._pendingTimer = setInterval(
      outsideAuditScope(() => void pendingSignIns.check()),
      PENDING_SIGN_IN_CHECK_INTERVAL_MS
    );
    this._pendingTimer.unref();
  }

  /** Stop the periodic refresh and checks. One already running finishes. */
  stop(): void {
    if (this._timer) clearInterval(this._timer);
    if (this._pendingTimer) clearInterval(this._pendingTimer);
    this._timer = undefined;
    this._pendingTimer = undefined;
  }

  /** Refresh now, or join the refresh already running. Never rejects. */
  refresh(): Promise<void> {
    if (this._inFlight) return this._inFlight;
    this._lastStartedAt = this._now();
    const run = this._run().finally(() => {
      this._inFlight = undefined;
    });
    this._inFlight = run;
    return run;
  }

  /**
   * Refresh because someone opened a page that shows sign-ins: join a refresh
   * already running, or start one unless the last began within
   * {@link SIGN_IN_REFRESH_MIN_GAP_MS}, check every sign-in still waiting, and
   * wait for both at most `maxWaitMs`.
   *
   * @param maxWaitMs - The longest to wait before answering with what is recorded.
   */
  async refreshOnDemand(maxWaitMs = SIGN_IN_REFRESH_WAIT_MS): Promise<void> {
    const refresh =
      this._inFlight ??
      (this._now() - this._lastStartedAt >= this._minGapMs ? this.refresh() : undefined);
    const waiting = this._pendingSignIns?.check();
    if (!refresh && !waiting) return;
    const pending = Promise.all([refresh, waiting]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxWaitMs);
      timer.unref();
    });
    await Promise.race([pending, waited]);
    clearTimeout(timer);
  }

  private async _run(): Promise<void> {
    try {
      const { changes, failures } = await this._registry.refreshSignIns();
      for (const change of changes) {
        logger.info('[Connectors] Sign-in status changed at the service', {
          connectionId: change.connectionId,
          from: change.from,
          to: change.to,
        });
      }
      await Promise.all(
        failures.map((failure) => {
          logger.warn('[Connectors] Could not list accounts to refresh sign-ins', {
            provider: failure.provider,
            message: failure.message,
          });
          return this._ways.recheckWay(failure.providerInstanceId);
        })
      );
    } catch (err) {
      // The connection store may be unavailable after a failed migration; the
      // next refresh tries again.
      logger.warn('[Connectors] Sign-in refresh failed', { err: String(err) });
    }
  }
}

/** Construction options for {@link PendingSignInCheck}. */
export interface PendingSignInCheckOptions {
  /** The connector database the sign-ins are kept in. */
  db: Db;
  /** Asks the service about one sign-in and records the result. */
  flows: Pick<ConnectorAuthenticationFlowService, 'poll'>;
  /** Clock; tests pin it. */
  now?: () => Date;
}

/**
 * Finishes sign-ins the person completed away from the app (DOR-5708).
 *
 * A sign-in that ends in the browser is recorded only when DorkOS asks the
 * service about it again ({@link ConnectorAuthenticationFlowService.poll}).
 * The app used to ask only while the Connections page held that sign-in's id
 * in its address, and the page that finishes a sign-in links back to
 * Connections without it, so a sign-in finished there expired unrecorded.
 *
 * This asks about every sign-in still waiting through the DorkOS account
 * (the `dorkos-managed` way), through that same poll: a sign-in past its time still
 * ends as expired and is never recorded, and one checked twice at once is
 * recorded once. Only that way: its client throws when the service can't be
 * reached, so an outage leaves the sign-in waiting, and it answers "pending"
 * until the person finishes. Other ways may report an outage as a failed
 * sign-in, and the test way says "connected" the first time it is asked, so
 * checking them would end a sign-in the person is still finishing.
 *
 * While one is waiting, each Connections read waits up to
 * {@link SIGN_IN_REFRESH_WAIT_MS} on this check, and the service is asked
 * every {@link PENDING_SIGN_IN_CHECK_INTERVAL_MS} until it ends or expires.
 */
export class PendingSignInCheck {
  private readonly _db: Db;
  private readonly _flows: PendingSignInCheckOptions['flows'];
  private readonly _now: () => Date;
  private _inFlight: Promise<void> | undefined;

  /**
   * Construct the check; nothing runs until {@link check}.
   *
   * @param opts - The database, the flow service, and an optional clock.
   */
  constructor(opts: PendingSignInCheckOptions) {
    this._db = opts.db;
    this._flows = opts.flows;
    this._now = opts.now ?? (() => new Date());
  }

  /** Check every waiting sign-in now, or join the check already running. Never rejects. */
  check(): Promise<void> {
    if (this._inFlight) return this._inFlight;
    // Outside the asking request's audit scope: later callers join this run,
    // and the timer starts it with no request at all.
    const run = runOutsideAuditScope(() => this._run()).finally(() => {
      this._inFlight = undefined;
    });
    this._inFlight = run;
    return run;
  }

  private async _run(): Promise<void> {
    let waiting: { id: string; ownerKind: string; ownerId: string }[];
    try {
      waiting = this._db
        .select({
          id: connectorAuthenticationFlows.id,
          ownerKind: connectorAuthenticationFlows.ownerKind,
          ownerId: connectorAuthenticationFlows.ownerId,
        })
        .from(connectorAuthenticationFlows)
        .innerJoin(
          connectorProviderInstances,
          eq(connectorProviderInstances.id, connectorAuthenticationFlows.providerInstanceId)
        )
        .where(
          and(
            eq(connectorProviderInstances.type, MANAGED_CLOUD_PROVIDER_TYPE),
            eq(connectorAuthenticationFlows.state, 'pending'),
            isNotNull(connectorAuthenticationFlows.providerFlowId),
            gt(connectorAuthenticationFlows.expiresAt, this._now().toISOString())
          )
        )
        .all();
    } catch (err) {
      logger.warn('[Connectors] Could not read waiting sign-ins', { err: String(err) });
      return;
    }
    // One at a time: there are rarely more than one, and the service is the
    // same for each.
    for (const flow of waiting) {
      const owner = ownerOf(flow);
      if (!owner) continue;
      try {
        await this._flows.poll(owner, flow.id);
      } catch (err) {
        // The managed service could not be reached: the sign-in stays
        // waiting, and the next check asks again until it expires.
        logger.warn('[Connectors] Could not check a waiting sign-in', {
          flowId: flow.id,
          err: String(err),
        });
      }
    }
  }
}

function ownerOf(flow: { ownerKind: string; ownerId: string }): ConnectorOwnerAuthority | null {
  if (flow.ownerKind === 'user') return { kind: 'user', userId: flow.ownerId };
  if (flow.ownerKind === 'local_install') {
    return { kind: 'local_install', installationId: flow.ownerId };
  }
  return null;
}
