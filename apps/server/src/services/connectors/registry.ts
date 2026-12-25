/**
 * The `ConnectorRegistry` — the server-side seam that holds the registered
 * {@link ConnectorProvider} backends, routes an opaque `ConnectionId` to
 * its owning provider, and refreshes every kept account's sign-in status from
 * its service with per-provider degradation.
 *
 * It is the connector analogue of `runtimeRegistry`: stable connection ids
 * resolve through private instance/account bindings, and the cross-provider
 * sign-in refresh degrades one unreachable provider to a `failures[]` entry
 * rather than failing the whole call (ADR-0310), exactly as session listing
 * degrades per runtime.
 *
 * The canonical `connections` table owns DorkOS identity and private provider
 * routing. The registry records a sign-in when it completes, refreshes its
 * status from provider listings, and tombstones it on disconnect; provider
 * vaults remain the source of truth for tokens.
 *
 * @module services/connectors/registry
 */
import { wakeAgentsForConnection } from '../heartbeats/event-wakes.js';
import type { Db } from '@dorkos/db';
import type {
  ConnectedAccount,
  ConnectorProvider,
  ConnectorProviderInstanceId,
  ConnectorToolkit,
  ProviderConnectedAccount,
} from '@dorkos/shared/connector-provider';
import type { ConnectionId } from '@dorkos/shared/connector-schemas';
import { connectorExecutionConfigDigest } from './execution/execution-config.js';
import { ConnectorCatalogCache, type KeptCatalogRead } from './resources/catalog-cache.js';
import {
  ConnectionStore,
  type ClosedConnection,
  type ConnectorProviderDeploymentMode,
  type RegisterProviderOptions,
  type SignInStatusChange,
  type StableConnectionBinding,
} from './connection-store.js';
import type {
  ConnectorMigrationResult,
  LegacyConnectionMigrationInput,
} from './legacy-connection-migration.js';
import { errorClass } from './unknown-failure.js';

/** Default per-provider deadline for an aggregation call, in milliseconds. */
const DEFAULT_PROVIDER_TIMEOUT_MS = 5_000;

/**
 * Default per-way deadline for the background sign-in refresh. Longer than an
 * aggregation read: nobody waits on it, and an account listing may follow
 * several pages, so a 5-second budget would fail a large way on every run.
 */
export const DEFAULT_SIGN_IN_REFRESH_TIMEOUT_MS = 20_000;

/** A provider that did not answer in the time it had. */
class ConnectorTimeoutError extends Error {}

/** One provider's degradation notice — a backend that failed or timed out. */
export interface ConnectorWarning {
  /** The backend type that degraded, e.g. `'composio'`. */
  provider: string;
  /** Human-readable reason the provider's accounts are missing from the aggregate. */
  message: string;
}

/** One registered instance whose account listing failed or timed out during a refresh. */
export interface SignInRefreshFailure {
  /** The instance whose listing failed. */
  providerInstanceId: ConnectorProviderInstanceId;
  /** Its backend type, e.g. `'composio'`. */
  provider: string;
  /** The class of what the listing threw. */
  error: string;
}

/** The result of refreshing every registered instance's sign-in status. */
export interface SignInRefreshResult {
  /** Every kept account whose recorded sign-in status changed. */
  changes: SignInStatusChange[];
  /** One entry per instance whose listing failed; its accounts were left as they were. */
  failures: SignInRefreshFailure[];
}

/** The result of a cross-provider `listToolkits` aggregation. */
export interface AggregatedToolkits {
  /** Every connectable toolkit returned by a reachable provider, deduped by slug. */
  toolkits: ConnectorToolkit[];
  /** One entry per provider that failed or timed out (never a hard failure). */
  warnings: ConnectorWarning[];
}

/** Construction options for {@link ConnectorRegistry}. */
export interface ConnectorRegistryOpts {
  /** The DorkOS database holding canonical connector identity and authority. */
  db: Db;
  /** Override the per-provider aggregation timeout (default 5s). */
  providerTimeoutMs?: number;
  /** Override the per-way sign-in refresh deadline (default 20s). */
  signInRefreshTimeoutMs?: number;
  /** Already-resolved application migration input. Production P1 supplies no operation set. */
  migration?: LegacyConnectionMigrationInput;
  /** Inject an authoritative store in focused tests. */
  connectionStore?: ConnectionStore;
  /** Verified account or installation that owns configured provider instances. */
  configuredOwner?: {
    readonly ownerKind: 'user' | 'local_install';
    readonly ownerId: string;
  };
  /** Each provider's kept app list. Default: kept in memory only. */
  catalogCache?: ConnectorCatalogCache;
}

/**
 * Reject after `ms` so one slow vendor can never block the aggregate.
 *
 * @param promise - The provider call to bound.
 * @param ms - The deadline in milliseconds.
 * @param label - A label for the timeout error message.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ConnectorTimeoutError(`${label} timed out after ${ms}ms`)),
      ms
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    );
  });
}

/**
 * Registry of connector backends with id → provider routing and degrading
 * cross-provider aggregation.
 */
export class ConnectorRegistry {
  private readonly _providerTimeoutMs: number;
  private readonly _signInRefreshTimeoutMs: number;
  private readonly _connections: ConnectionStore;
  private readonly _providers = new Map<string, ConnectorProvider>();
  private readonly _defaultInstanceByType = new Map<string, ConnectorProviderInstanceId>();
  private readonly _catalog: ConnectorCatalogCache;
  /** Setup fingerprint each live instance registered with; binds its kept app list. */
  private readonly _configDigests = new Map<ConnectorProviderInstanceId, string>();
  private readonly _removalListeners = new Set<(instanceId: ConnectorProviderInstanceId) => void>();

  /**
   * Construct the registry over the canonical connector database.
   *
   * @param opts - The database and optional timeout; see {@link ConnectorRegistryOpts}.
   */
  constructor(opts: ConnectorRegistryOpts) {
    this._providerTimeoutMs = opts.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    this._signInRefreshTimeoutMs =
      opts.signInRefreshTimeoutMs ?? DEFAULT_SIGN_IN_REFRESH_TIMEOUT_MS;
    this._catalog = opts.catalogCache ?? new ConnectorCatalogCache();
    // The kept app list is dropped through the same notice as every other
    // copy kept for a way, so there is one invalidation path.
    this.onProviderInstanceRemoved((instanceId) => this._catalog.drop(instanceId));
    this._connections =
      opts.connectionStore ??
      new ConnectionStore({
        db: opts.db,
        migration: opts.migration,
        ...(opts.configuredOwner && { configuredOwner: opts.configuredOwner }),
      });
  }

  /** Current source-of-truth migration health for route-level 503 responses. */
  migrationHealth(): ConnectorMigrationResult {
    return this._connections.health();
  }

  /** Reject connector work while the stable source-of-truth migration is unavailable. */
  assertAvailable(): void {
    this._connections.assertAvailable();
  }

  /** Revoke all durable connector authority owned by one removed agent. */
  removeAgentAccess(agentId: string): string[] {
    return this._connections.removeAgentAccess(agentId);
  }

  /** Revoke one agent's durable authority for one exact stable connection. */
  removeAgentConnectionAccess(agentId: string, connectionId: ConnectionId): void {
    this._connections.removeAgentConnectionAccess(agentId, connectionId);
  }

  /** Fence retained legacy consent before an agent is removed. */
  recordAgentRemoval(agentId: string): void {
    this._connections.recordAgentRemoval(agentId);
  }

  /**
   * Register an exact backend instance. The most recently registered instance
   * becomes the compatibility default for its type; other instances remain
   * independently registered and routable.
   *
   * @param provider - The backend to register.
   * @param executionConfigDigest - Secret-free fingerprint of execution material.
   * @param mode - Server-owned deployment and payer mode; direct registrations are BYO.
   * @param options - Accounts that keep their access through a setup change.
   */
  register(
    provider: ConnectorProvider,
    executionConfigDigest?: string,
    mode: ConnectorProviderDeploymentMode = 'byo',
    options: RegisterProviderOptions = {}
  ): void {
    const digest =
      executionConfigDigest ??
      connectorExecutionConfigDigest({
        source: 'direct-registration',
        instanceId: provider.instanceId,
        type: provider.type,
        capabilities: provider.getCapabilities(),
      });
    if (this._connections.health().status === 'ready') {
      this._connections.registerProvider(provider, digest, mode, options);
    }
    // Registering over a live registration, even with the same object, is a
    // setup change too: everything kept for the way is dropped.
    const wasLive = this._providers.has(provider.instanceId);
    this._providers.set(provider.instanceId, provider);
    this._configDigests.set(provider.instanceId, digest);
    this._defaultInstanceByType.set(provider.type, provider.instanceId);
    if (wasLive) this.notifyRemoved(provider.instanceId);
  }

  /**
   * Be told whenever a configured instance is removed or registered again
   * over a live registration, so anything kept for it (its app list, an app's
   * action list) is dropped.
   *
   * @param listener - Called with the instance id after it leaves the registry.
   * @returns A function that stops the notifications.
   */
  onProviderInstanceRemoved(
    listener: (instanceId: ConnectorProviderInstanceId) => void
  ): () => void {
    this._removalListeners.add(listener);
    return () => this._removalListeners.delete(listener);
  }

  private notifyRemoved(instanceId: ConnectorProviderInstanceId): void {
    for (const listener of this._removalListeners) {
      try {
        listener(instanceId);
      } catch {
        // A listener's failure never blocks a registry change.
      }
    }
  }

  /**
   * Resolve the durable material generation only while this exact provider
   * object remains registered for its configured instance.
   *
   * @param provider - Exact object captured when an upstream flow began.
   */
  providerExecutionConfigGeneration(provider: ConnectorProvider): number | undefined {
    if (this._providers.get(provider.instanceId) !== provider) return undefined;
    return this._connections.providerExecutionConfigGeneration(provider.instanceId);
  }

  /**
   * Remove one exact provider instance while retaining every sibling instance.
   * If it was the type's compatibility default, choose the lexically first
   * remaining instance so legacy type selectors continue deterministically.
   *
   * The instance's kept row is marked unavailable even when nothing is live
   * here: at boot, a way that worked last run and fails its check this run
   * was never registered, and its row must not keep saying it is available.
   *
   * @param instanceId - Exact configured provider instance to disable.
   */
  unregisterProviderInstance(instanceId: ConnectorProviderInstanceId): void {
    const provider = this._providers.get(instanceId);
    if (this._connections.health().status === 'ready') {
      this._connections.unregisterProvider(instanceId);
    }
    if (!provider) return;
    this._providers.delete(instanceId);
    // Every key change, setup change and removal passes through here, so the
    // kept app list goes with the registration it was listed under.
    this._configDigests.delete(instanceId);
    this.notifyRemoved(instanceId);
    if (this._defaultInstanceByType.get(provider.type) === instanceId) {
      const fallback = [...this._providers.values()]
        .filter((candidate) => candidate.type === provider.type)
        .sort((left, right) => left.instanceId.localeCompare(right.instanceId))[0];
      if (fallback) this._defaultInstanceByType.set(provider.type, fallback.instanceId);
      else this._defaultInstanceByType.delete(provider.type);
    }
  }

  /**
   * Tombstone one `test-connector` provider instance's own connections — see
   * {@link ConnectionStore.purgeTestConnectorConnections}, which does the
   * actual tombstoning (never a hard delete — a DB trigger refuses that) and
   * refuses (throws) an instance whose persisted type isn't `test-connector`.
   * For an ephemeral, scripted provider only; never reachable for a real
   * (`composio`/`nango`) instance, whose history is meant to survive a
   * credential rotation, and never called for one — the guard is what makes
   * that a refusal rather than a policy this method merely doesn't exercise.
   *
   * @param instanceId - The ephemeral `test-connector` instance to purge.
   * @throws {Error} If a persisted provider instance exists at `instanceId` and its type isn't `test-connector`.
   */
  purgeTestConnectorConnections(instanceId: ConnectorProviderInstanceId): void {
    if (this._connections.health().status === 'ready') {
      this._connections.purgeTestConnectorConnections(instanceId);
    }
  }

  /**
   * Remove a backend registration. Idempotent — unregistering an absent type is
   * a no-op, so a credential-delete reload can call it unconditionally.
   *
   * Canonical account bindings survive: `providerForAccount`
   * already tolerates a missing provider (returns `undefined`) and every route
   * degrades rather than throws, so re-registering the type later restores
   * routing for the same accounts.
   *
   * @param type - The backend type to remove, e.g. `'composio'`.
   */
  unregister(type: string): void {
    const instanceId = this._defaultInstanceByType.get(type);
    if (!instanceId) return;
    this.unregisterProviderInstance(instanceId);
  }

  /** Every registered provider, in registration order. */
  listProviders(): ConnectorProvider[] {
    return [...this._providers.values()];
  }

  /**
   * Resolve a provider by its backend type.
   *
   * @param type - The backend type, e.g. `'composio'`.
   */
  resolveProvider(type: string): ConnectorProvider | undefined {
    const instanceId = this._defaultInstanceByType.get(type);
    return instanceId ? this._providers.get(instanceId) : undefined;
  }

  /** Resolve one exact configured provider instance. */
  resolveProviderInstance(instanceId: ConnectorProviderInstanceId): ConnectorProvider | undefined {
    return this._providers.get(instanceId);
  }

  /**
   * The execution-material fingerprint last stored for one instance, which
   * outlives unregistering and restarts. `undefined` while the connection
   * store is unavailable or the instance was never registered.
   *
   * @param instanceId - The configured instance.
   */
  storedExecutionConfigDigest(instanceId: ConnectorProviderInstanceId): string | undefined {
    if (this._connections.health().status !== 'ready') return undefined;
    return this._connections.storedExecutionConfigDigest(instanceId);
  }

  /**
   * Whether accounts connected through one provider instance are still kept,
   * registered or not. `false` while the connection store is unavailable.
   *
   * @param instanceId - The instance the accounts were connected through.
   */
  hasLiveConnections(instanceId: ConnectorProviderInstanceId): boolean {
    if (this._connections.health().status !== 'ready') return false;
    return this._connections.hasLiveConnections(instanceId);
  }

  /**
   * Close the kept accounts of one registered instance that its complete,
   * successful account listing no longer contains (see
   * {@link ConnectionStore.closeUnlistedConnections}). A no-op while the
   * connection store is unavailable.
   *
   * @param provider - The registered instance the listing came from.
   * @param listed - Every account that listing returned.
   * @returns The accounts closed.
   */
  closeUnlistedConnections(
    provider: ConnectorProvider,
    listed: readonly ProviderConnectedAccount[]
  ): ClosedConnection[] {
    if (this._connections.health().status !== 'ready') return [];
    return this._connections.closeUnlistedConnections(
      provider.instanceId,
      new Set(listed.map((account) => account.externalAccountRef))
    );
  }

  /**
   * Route an active account id to the provider that owns it, via the canonical
   * private binding. Returns `undefined` when the id is unknown, locally paused
   * or disconnected, provider-expired, or its exact provider is unavailable.
   * Disconnect reads the tombstone with {@link accountBinding} instead.
   *
   * @param connectionId - The stable connection id to route.
   */
  providerForAccount(connectionId: ConnectionId): ConnectorProvider | undefined {
    const binding = this.accountBinding(connectionId);
    if (!binding || binding.status !== 'active') return undefined;
    return this.resolveProviderInstance(binding.providerInstanceId);
  }

  /**
   * Read the canonical private binding for an account id — the provider-neutral
   * metadata (owning provider, toolkit, label, custody, status) used by owner
   * management, broker routing, and retained access status. Returns
   * `undefined` when the id is unknown.
   *
   * @param connectionId - The stable connection id to look up.
   */
  accountBinding(connectionId: ConnectionId): StableConnectionBinding | undefined {
    return this._connections.binding(connectionId);
  }

  /** Resolve the one disconnected connection a provider connect flow can safely restore. */
  disconnectedConnectionFor(
    provider: ConnectorProvider,
    toolkit: string,
    label?: string
  ): ConnectionId | undefined {
    return this._connections.disconnectedConnectionFor(provider.instanceId, toolkit, label);
  }

  /**
   * Move a provider's saved accounts from service ids it renamed to the ids it
   * now lists them under. A no-op while the connection store is unavailable.
   *
   * @param provider - The provider that renamed them.
   * @param renames - Old service id → new service id.
   */
  renameServices(provider: ConnectorProvider, renames: ReadonlyMap<string, string>): void {
    if (this._connections.health().status !== 'ready') return;
    this._connections.renameServices(provider.instanceId, renames);
  }

  /**
   * Reconcile a provider-owned account to its stable DorkOS connection. Called
   * after a successful `pollConnect` and provider inventory refresh.
   *
   * @param account - The freshly connected account to persist for routing.
   */
  recordConnect(
    provider: ConnectorProvider,
    account: ProviderConnectedAccount,
    options: { allowRemovedReplacement?: boolean } = {}
  ): ConnectedAccount {
    return this._connections.reconcile(provider, account, {
      restoreDisconnected: true,
      ...options,
    });
  }

  /**
   * Tombstone a stable connection and revoke its active local authority. Called
   * on `disconnect`; an unknown id is a no-op.
   *
   * **Cascades to every persisted connector attachment of this account**
   * (connection-scoping spec `specs/connection-scoping/` §Part 1 Revocation):
   * both the agent-level standing table and the session-level override table
   * are cleared for `connectionId`, across every agent/session that ever
   * attached it. A disconnected account's credential is gone — leaving a
   * consent row pointing at it would let the same private provider account
   * silently inherit stale consent after a future reconnect. This method does not, by
   * itself, call the provider's disconnect operation. Callers close this durable
   * authority first, then attempt external cleanup; only a separately verified
   * acknowledgement may replace the unknown cleanup state.
   *
   * @param connectionId - The stable connection id to disconnect.
   */
  recordDisconnect(connectionId: ConnectionId): void {
    this._connections.revokeConnection(connectionId);
  }

  /** Pause or resume a stable connection without changing provider authentication state. */
  setPaused(connectionId: ConnectionId, paused: boolean): void {
    this._connections.setPaused(connectionId, paused);
  }

  /** Pause a connected account while a "Sign in again" runs (see {@link ConnectionStore.holdForSignIn}). */
  holdForSignIn(connectionId: ConnectionId): void {
    this._connections.holdForSignIn(connectionId);
  }

  /** Lift a sign-in's own pause (see {@link ConnectionStore.releaseSignInHold}). */
  releaseSignInHold(connectionId: ConnectionId): boolean {
    return this._connections.releaseSignInHold(connectionId);
  }

  /** Replace the operator-facing label of one stable connection. */
  setLabel(connectionId: ConnectionId, label: string): void {
    this._connections.setLabel(connectionId, label);
  }

  /**
   * Refresh the sign-in status of every kept account from its service: list
   * the accounts of every registered instance that lists accounts, in
   * parallel, and record what each successful listing reports (see
   * {@link ConnectionStore.refreshSignInStatus}). Degrades per instance: a
   * listing that throws or times out becomes a `failures[]` entry and its
   * accounts keep the status they had, so an outage never reads as a sign-in
   * that ended (ADR-0310). Only the sign-in status and when it was checked
   * change; no account is added, closed or removed here.
   */
  async refreshSignIns(): Promise<SignInRefreshResult> {
    this._connections.assertAvailable();
    const providers = this.listProviders().filter(
      (provider) => provider.getCapabilities().capabilities.accounts.status === 'available'
    );
    const startedAt = new Date().toISOString();
    const settled = await Promise.allSettled(
      providers.map((provider) =>
        withTimeout(provider.listAccounts(), this._signInRefreshTimeoutMs, provider.type)
      )
    );
    const changes: SignInStatusChange[] = [];
    const failures: SignInRefreshFailure[] = [];
    settled.forEach((result, index) => {
      const provider = providers[index]!;
      if (result.status === 'fulfilled') {
        changes.push(...this.recordSignInStatus(provider, result.value, startedAt));
      } else {
        failures.push({
          providerInstanceId: provider.instanceId,
          provider: provider.type,
          error: errorClass(result.reason),
        });
      }
    });
    return { changes, failures };
  }

  /**
   * Record the sign-in status one successful account listing from a
   * registered instance reports (see {@link ConnectionStore.refreshSignInStatus}).
   * A no-op while the connection store is unavailable, or once the instance
   * has been replaced or removed since the listing began.
   *
   * @param provider - The registered instance the listing came from.
   * @param listed - Every account that listing returned.
   * @param listingStartedAt - When the listing was requested (ISO-8601).
   * @returns The kept accounts whose recorded status changed.
   */
  recordSignInStatus(
    provider: ConnectorProvider,
    listed: readonly ProviderConnectedAccount[],
    listingStartedAt: string
  ): SignInStatusChange[] {
    if (this._connections.health().status !== 'ready') return [];
    if (this._providers.get(provider.instanceId) !== provider) return [];
    const changes = this._connections.refreshSignInStatus(
      provider.instanceId,
      listed,
      listingStartedAt
    );
    // A connection that lost access wakes the agents it serves (spec `heartbeats` §3.3).
    for (const change of changes) {
      if (change.to === 'expired' || change.to === 'revoked')
        wakeAgentsForConnection(change.connectionId);
    }
    return changes;
  }

  /**
   * Record that the service refused an action because an account's sign-in
   * ended (see {@link ConnectionStore.markSignInEnded}). A no-op while the
   * connection store is unavailable.
   *
   * @param connectionId - The account the action used.
   * @param status - What the service reported.
   * @returns Whether the recorded status changed.
   */
  markSignInEnded(connectionId: ConnectionId, status: 'expired' | 'revoked'): boolean {
    if (this._connections.health().status !== 'ready') return false;
    const changed = this._connections.markSignInEnded(connectionId, status);
    if (changed) wakeAgentsForConnection(connectionId);
    return changed;
  }

  /**
   * One registered provider's whole app list, read through its kept copy when
   * its service type keeps one (see `resources/catalog-cache.ts`).
   *
   * @param provider - A provider this registry currently holds.
   * @param signal - The reader's deadline; it stops this read waiting, never the shared listing.
   * @throws When the provider is no longer registered, or it has no kept list and listing fails.
   */
  readCatalog(provider: ConnectorProvider, signal: AbortSignal): Promise<KeptCatalogRead> {
    const digest = this._configDigests.get(provider.instanceId);
    if (digest === undefined || this._providers.get(provider.instanceId) !== provider) {
      return Promise.reject(new Error(`${provider.type} is no longer set up.`));
    }
    return this._catalog.read(provider, digest, signal);
  }

  /**
   * Whether one registered way is known to reach one app: its app list, as
   * already held in memory, names the app. `false` when it doesn't, or when
   * nothing is held yet, so an answer is only ever "yes" on evidence.
   *
   * @param instanceId - The way's registered instance.
   * @param toolkit - The app's slug.
   */
  reachesApp(instanceId: ConnectorProviderInstanceId, toolkit: string): boolean {
    const digest = this._configDigests.get(instanceId);
    if (digest === undefined || !this._providers.has(instanceId)) return false;
    return (
      this._catalog.heldInMemory(instanceId, digest)?.some((entry) => entry.slug === toolkit) ??
      false
    );
  }

  /**
   * The logo address one app's kept app list recorded, looking only in kept
   * copies (never listing a service upstream), in registration order. The logo
   * route's source: a URL the server's own list recorded, never one a request
   * names, and a logo miss costs no catalog read.
   *
   * @param serviceSlug - The catalog's service id.
   */
  async keptLogoUrl(serviceSlug: string): Promise<string | undefined> {
    for (const provider of this.listProviders()) {
      const digest = this._configDigests.get(provider.instanceId);
      if (digest === undefined) continue;
      const toolkits = await this._catalog.peek(provider, digest);
      const logoUrl = toolkits?.find((toolkit) => toolkit.slug === serviceSlug)?.logoUrl;
      if (logoUrl) return logoUrl;
    }
    return undefined;
  }

  /**
   * Aggregate connectable toolkits across every registered provider in parallel
   * with the same per-provider degradation, deduped by slug (first provider to
   * offer a service wins the row) so the discovery picker shows each service
   * once.
   */
  async listToolkits(): Promise<AggregatedToolkits> {
    this._connections.assertAvailable();
    const { items, warnings } = await this._aggregate((provider) => provider.listToolkits());
    const bySlug = new Map<string, ConnectorToolkit>();
    for (const toolkit of items) if (!bySlug.has(toolkit.slug)) bySlug.set(toolkit.slug, toolkit);
    return { toolkits: [...bySlug.values()], warnings };
  }

  /**
   * Find every registered provider whose kept app list includes `toolkitSlug`,
   * with the same per-provider timeout + degradation as the aggregation paths:
   * a provider that throws or hangs listing its apps becomes a `warnings[]` entry rather
   * than blocking the caller. Used by the provider-neutral recommendation
   * capability so discovery degrades on a slow provider instead of hanging.
   *
   * @param toolkitSlug - The service slug to match against each provider's toolkits.
   */
  async providersForToolkit(
    toolkitSlug: string
  ): Promise<{ providers: ConnectorProvider[]; warnings: ConnectorWarning[] }> {
    this._connections.assertAvailable();
    const providers = this.listProviders();
    const settled = await Promise.allSettled(
      providers.map((provider) =>
        withTimeout(
          // The kept app list, so a recommendation never re-lists a whole catalog.
          this.readCatalog(provider, new AbortController().signal).then((read) =>
            read.status === 'ok' ? read.toolkits : Promise.reject(new Error(read.reason))
          ),
          this._providerTimeoutMs,
          provider.type
        )
      )
    );

    const matching: ConnectorProvider[] = [];
    const warnings: ConnectorWarning[] = [];
    settled.forEach((result, i) => {
      const provider = providers[i]!;
      if (result.status === 'fulfilled') {
        if (result.value.some((tk) => tk.slug === toolkitSlug)) matching.push(provider);
      } else {
        const reason: unknown = result.reason;
        warnings.push({
          provider: provider.type,
          message: reason instanceof Error ? reason.message : String(reason),
        });
      }
    });

    return { providers: matching, warnings };
  }

  /**
   * Run `call` against every registered provider in parallel with a per-provider
   * timeout, collecting the fulfilled results and degrading each rejection or
   * timeout to a `warnings[]` entry — the shared aggregation/degradation core
   * (ADR-0310).
   *
   * @param call - The per-provider call to fan out.
   */
  private async _aggregate<T>(
    call: (provider: ConnectorProvider) => Promise<T[]>
  ): Promise<{ items: T[]; warnings: ConnectorWarning[] }> {
    const providers = this.listProviders();
    const settled = await Promise.allSettled(
      providers.map((provider) =>
        withTimeout(call(provider), this._providerTimeoutMs, provider.type)
      )
    );

    const items: T[] = [];
    const warnings: ConnectorWarning[] = [];
    settled.forEach((result, i) => {
      const provider = providers[i]!;
      if (result.status === 'fulfilled') {
        items.push(...result.value);
      } else {
        const reason: unknown = result.reason;
        warnings.push({
          provider: provider.type,
          message: reason instanceof Error ? reason.message : String(reason),
        });
      }
    });

    return { items, warnings };
  }
}
