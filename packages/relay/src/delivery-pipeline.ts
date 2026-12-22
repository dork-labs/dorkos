/**
 * Endpoint delivery pipeline for the Relay message bus.
 *
 * Handles per-endpoint delivery with backpressure checks, circuit breaker
 * gating, budget enforcement, Maildir writes, SQLite indexing, and
 * synchronous subscription handler dispatch.
 *
 * @module relay/delivery-pipeline
 */
import type { RelayEnvelope } from '@dorkos/shared/relay-schemas';
import { enforceBudget } from './budget-enforcer.js';
import { checkBackpressure } from './backpressure.js';
import type { SubscriptionRegistry } from './subscription-registry.js';
import type { MaildirStore } from './maildir-store.js';
import type { SqliteIndex } from './sqlite-index.js';
import type { DeadLetterQueue } from './dead-letter-queue.js';
import type { SignalEmitter } from './signal-emitter.js';
import type { CircuitBreakerManager } from './circuit-breaker.js';
import type { BackpressureConfig, EndpointInfo } from './types.js';

/** Internal result from delivering to a single endpoint. */
export interface EndpointDeliveryResult {
  delivered: boolean;
  rejected?: {
    endpointHash: string;
    reason: 'backpressure' | 'circuit_open' | 'rate_limited' | 'budget_exceeded';
  };
  pressure?: number;
}

/** Dependencies injected into the DeliveryPipeline. */
export interface DeliveryPipelineDeps {
  sqliteIndex: SqliteIndex;
  maildirStore: MaildirStore;
  subscriptionRegistry: SubscriptionRegistry;
  circuitBreaker: CircuitBreakerManager;
  signalEmitter: SignalEmitter;
  deadLetterQueue: DeadLetterQueue;
}

/**
 * How long (ms) to retain a dispatched message ID in the dedup set.
 *
 * Chokidar fires `add` events within a few hundred milliseconds of the
 * Maildir write. 5 seconds is comfortably larger than any realistic delay
 * while keeping memory usage negligible.
 */
const DISPATCH_DEDUP_TTL_MS = 5_000;

/**
 * Delivers envelopes to individual Maildir endpoints with reliability checks.
 *
 * Pipeline order per endpoint:
 * 1. Backpressure check — rejects if mailbox is full, emits warning signal
 * 2. Circuit breaker check — rejects if breaker is OPEN for this endpoint
 * 3. Budget enforcement — rejects expired/over-hop/over-call messages to DLQ
 * 4. Maildir delivery — writes envelope file, records CB success/failure
 * 5. SQLite indexing + synchronous handler dispatch
 */
export class DeliveryPipeline {
  /**
   * Set of message IDs that have already been dispatched to subscription
   * handlers via the synchronous fast-path in `dispatchToSubscribers`.
   *
   * Used by `WatcherManager` to skip re-dispatch when chokidar fires an
   * `add` event for the same Maildir file shortly after delivery.
   */
  private readonly recentlyDispatched = new Set<string>();

  /** Active dedup cleanup timers, tracked for graceful shutdown. */
  private readonly dedupTimers = new Set<NodeJS.Timeout>();

  constructor(
    private readonly deps: DeliveryPipelineDeps,
    private backpressureConfig: BackpressureConfig
  ) {}

  /** Update the backpressure config (called on hot-reload). */
  setBackpressureConfig(config: BackpressureConfig): void {
    this.backpressureConfig = config;
  }

  /**
   * Clean up all pending dedup timers and clear the dedup set.
   *
   * Call during RelayCore shutdown to prevent leaked timers that would
   * keep the Node process alive.
   */
  close(): void {
    for (const timer of this.dedupTimers) clearTimeout(timer);
    this.dedupTimers.clear();
    this.recentlyDispatched.clear();
  }

  /**
   * Returns `true` if this message ID was already dispatched synchronously
   * during `deliverToEndpoint`. Called by `WatcherManager` before claiming.
   *
   * @param messageId - The Maildir-assigned message ID to check
   */
  wasDispatched(messageId: string): boolean {
    return this.recentlyDispatched.has(messageId);
  }

  /**
   * Deliver an envelope to a single endpoint.
   *
   * @param endpoint - The target endpoint
   * @param envelope - The envelope to deliver
   * @returns Delivery status, rejection info, and pressure ratio
   */
  async deliverToEndpoint(
    endpoint: EndpointInfo,
    envelope: RelayEnvelope,
    beforeEffect?: () => void
  ): Promise<EndpointDeliveryResult> {
    beforeEffect?.();
    // 1. Backpressure check
    const newCount = this.deps.sqliteIndex.countNewByEndpoint(endpoint.subject);
    const bpResult = checkBackpressure(newCount, this.backpressureConfig);

    if (bpResult.pressure >= this.backpressureConfig.pressureWarningAt) {
      this.deps.signalEmitter.emit(endpoint.subject, {
        type: 'backpressure',
        state: bpResult.allowed ? 'warning' : 'critical',
        endpointSubject: endpoint.subject,
        timestamp: new Date().toISOString(),
        data: { pressure: bpResult.pressure, currentSize: bpResult.currentSize },
      });
    }

    if (!bpResult.allowed) {
      return {
        delivered: false,
        rejected: { endpointHash: endpoint.subject, reason: 'backpressure' },
        pressure: bpResult.pressure,
      };
    }

    beforeEffect?.();
    // 2. Circuit breaker check
    const cbResult = this.deps.circuitBreaker.check(endpoint.subject);
    if (!cbResult.allowed) {
      return {
        delivered: false,
        rejected: { endpointHash: endpoint.subject, reason: 'circuit_open' },
        pressure: bpResult.pressure,
      };
    }

    // 3. Budget enforcement
    const budgetResult = enforceBudget(envelope, endpoint.subject);
    if (!budgetResult.allowed) {
      beforeEffect?.();
      await this.deps.deadLetterQueue.reject(
        endpoint.subject,
        envelope,
        budgetResult.reason ?? 'budget enforcement failed',
        beforeEffect
      );
      return {
        delivered: false,
        rejected: { endpointHash: endpoint.subject, reason: 'budget_exceeded' },
        pressure: bpResult.pressure,
      };
    }

    // Build the envelope with updated budget for this specific delivery
    const deliveryEnvelope: RelayEnvelope = {
      ...envelope,
      budget: budgetResult.updatedBudget!,
    };

    // 4. Deliver to Maildir
    beforeEffect?.();
    const deliverResult = await this.deps.maildirStore.deliver(endpoint.subject, deliveryEnvelope);
    beforeEffect?.();
    if (!deliverResult.ok) {
      this.deps.circuitBreaker.recordFailure(endpoint.subject);
      await this.deps.deadLetterQueue.reject(
        endpoint.subject,
        envelope,
        `delivery failed: ${deliverResult.error}`,
        beforeEffect
      );
      return { delivered: false, pressure: bpResult.pressure };
    }

    // Record successful delivery for circuit breaker
    this.deps.circuitBreaker.recordSuccess(endpoint.subject);

    // Index in SQLite
    beforeEffect?.();
    this.deps.sqliteIndex.insertMessage({
      id: deliverResult.messageId,
      subject: deliveryEnvelope.subject,
      endpointHash: endpoint.subject,
      status: 'pending',
      createdAt: deliveryEnvelope.createdAt,
      expiresAt: deliveryEnvelope.budget.ttl
        ? new Date(deliveryEnvelope.budget.ttl).toISOString()
        : null,
    });

    // Synchronous fast-path: dispatch to matching subscription handlers
    await this.dispatchToSubscribers(endpoint, deliverResult.messageId, beforeEffect);

    return { delivered: true, pressure: bpResult.pressure };
  }

  /**
   * Dispatch a delivered envelope to all matching subscription handlers.
   *
   * Claims the message from `new/` to `cur/`, invokes all handlers,
   * then completes (removes from `cur/`) on success or moves to `failed/`
   * on error. Handlers receive the claimed envelope read from disk.
   *
   * @param endpoint - The endpoint that received the message
   * @param messageId - The Maildir-assigned message ID (ULID filename)
   */
  async dispatchToSubscribers(
    endpoint: EndpointInfo,
    messageId: string,
    beforeEffect?: () => void
  ): Promise<void> {
    beforeEffect?.();
    const handlers = this.deps.subscriptionRegistry.getSubscribers(endpoint.subject);
    if (handlers.length === 0) return;

    // Claim the message (move from new/ to cur/)
    const claimResult = await this.deps.maildirStore.claim(endpoint.subject, messageId);
    beforeEffect?.();
    if (!claimResult.ok) return;

    // Mark as dispatched before invoking handlers so WatcherManager can skip
    // the duplicate chokidar-triggered dispatch even if a handler is slow.
    this.recentlyDispatched.add(messageId);
    const timer = setTimeout(() => {
      this.recentlyDispatched.delete(messageId);
      this.dedupTimers.delete(timer);
    }, DISPATCH_DEDUP_TTL_MS);
    this.dedupTimers.add(timer);

    if (!beforeEffect) {
      // Preserve watcher/recovery and ordinary untracked delivery behavior.
      try {
        await Promise.all(handlers.map((handler) => handler(claimResult.envelope)));
        await this.deps.maildirStore.complete(endpoint.subject, messageId);
        this.deps.sqliteIndex.updateStatus(messageId, endpoint.subject, 'delivered');
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const result = await this.deps.maildirStore.fail(endpoint.subject, messageId, reason);
        if (result.ok) {
          this.deps.sqliteIndex.updateStatus(messageId, endpoint.subject, 'failed');
          this.deps.circuitBreaker.recordFailure(endpoint.subject);
        }
      }
      return;
    }

    // Only handler errors are captured. Effect-fence errors reject the publish,
    // never entering the failed-message path or consuming caller transactions.
    const outcomes = await Promise.all(
      handlers.map(async (handler) => {
        beforeEffect();
        try {
          await handler(claimResult.envelope);
          return undefined;
        } catch (error) {
          return { error };
        }
      })
    );
    beforeEffect();
    const handlerFailure = outcomes.find((outcome) => outcome !== undefined);

    beforeEffect?.();
    if (!handlerFailure) {
      await this.deps.maildirStore.complete(endpoint.subject, messageId);
      beforeEffect?.();
      this.deps.sqliteIndex.updateStatus(messageId, endpoint.subject, 'delivered');
    } else {
      // If cur/ was already settled concurrently, do not fabricate a failure.
      const error = handlerFailure.error;
      const reason = error instanceof Error ? error.message : String(error);
      const failResult = await this.deps.maildirStore.fail(endpoint.subject, messageId, reason);
      beforeEffect?.();
      if (failResult.ok) {
        this.deps.sqliteIndex.updateStatus(messageId, endpoint.subject, 'failed');
        this.deps.circuitBreaker.recordFailure(endpoint.subject);
      }
    }
  }
}
