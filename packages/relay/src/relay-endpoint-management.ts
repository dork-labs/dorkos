/**
 * Endpoint lifecycle management for the Relay message bus.
 *
 * Handles endpoint registration/unregistration, Maildir store
 * directory management, watcher lifecycle, and query facade methods
 * for endpoints, messages, dead letters, access rules, and metrics.
 *
 * @module relay/relay-endpoint-management
 */
import type { RelayAccessRule } from '@dorkos/shared/relay-schemas';
import type { EndpointRegistry } from './endpoint-registry.js';
import type { MaildirStore } from './maildir-store.js';
import type { SqliteIndex, IndexedMessage } from './sqlite-index.js';
import type { DeadLetterQueue, DeadLetterEntry, ListDeadOptions } from './dead-letter-queue.js';
import type { AccessControl } from './access-control.js';
import type { WatcherManager } from './watcher-manager.js';
import type { EndpointInfo, RelayMetrics } from './types.js';

/** Dependencies injected into the endpoint management module. */
export interface EndpointManagementDeps {
  endpointRegistry: EndpointRegistry;
  maildirStore: MaildirStore;
  sqliteIndex: SqliteIndex;
  deadLetterQueue: DeadLetterQueue;
  accessControl: AccessControl;
  watcherManager: WatcherManager;
}

/** An inbox message: index metadata joined with the envelope from Maildir. */
export interface InboxMessage extends IndexedMessage {
  /**
   * The envelope payload read from the Maildir file, or `null` when the
   * file is no longer on disk (acknowledged/completed messages are removed).
   */
  payload: unknown;
}

/** Options accepted by {@link executeReadInbox}. */
export interface ReadInboxOptions {
  /**
   * Status filter. Accepts DB statuses (`pending`, `delivered`, `failed`),
   * Maildir aliases (`new`, `cur`), natural-language aliases (`unread`,
   * `read`), and `all` to opt out of filtering entirely. Omitted or
   * `undefined` behaves like `all` — callers that want to exclude
   * budget-rejected `failed` messages by default (e.g. the HTTP route) must
   * pass `pending` explicitly rather than relying on this default.
   */
  status?: string;
  cursor?: string;
  limit?: number;
  /**
   * Acknowledge returned unread messages: each is claimed and completed in
   * Maildir and its index status transitions to `delivered`, so subsequent
   * `status: 'unread'` reads no longer return it.
   */
  ack?: boolean;
}

// --- Endpoint Registration ---

/** Options accepted by {@link executeRegisterEndpoint}. */
export interface RegisterEndpointOptions {
  /**
   * Relay subject of the principal registering this endpoint, recorded as
   * {@link EndpointInfo.owner}. Omit for endpoints the server registers on its
   * own behalf; an omitted owner means nobody owns the endpoint.
   */
  owner?: string;
}

/**
 * Register a new message endpoint (creates Maildir directories).
 *
 * Also starts a chokidar watcher on the endpoint's `new/` directory
 * to enable push delivery to subscription handlers.
 *
 * @param subject - The hierarchical subject for this endpoint
 * @param options - Optional registration options (see {@link RegisterEndpointOptions})
 * @param deps - Injected dependencies
 * @returns The registered EndpointInfo
 */
export async function executeRegisterEndpoint(
  subject: string,
  options: RegisterEndpointOptions | undefined,
  deps: EndpointManagementDeps
): Promise<EndpointInfo> {
  const info = await deps.endpointRegistry.registerEndpoint(subject, options);
  await deps.maildirStore.ensureMaildir(info.subject);
  await deps.watcherManager.startWatcher(info);
  return info;
}

/**
 * Unregister an endpoint and stop its watcher.
 *
 * @param subject - The subject of the endpoint to unregister
 * @param deps - Injected dependencies
 * @returns `true` if the endpoint was found and removed
 */
export async function executeUnregisterEndpoint(
  subject: string,
  deps: EndpointManagementDeps
): Promise<boolean> {
  const endpoint = deps.endpointRegistry.getEndpoint(subject);
  if (endpoint) {
    await deps.watcherManager.stopWatcher(endpoint.subject);
  }
  return deps.endpointRegistry.unregisterEndpoint(subject);
}

// --- Query Facade ---

/**
 * List all registered endpoints.
 *
 * @param deps - Injected dependencies
 * @returns Array of EndpointInfo objects
 */
export function executeListEndpoints(deps: EndpointManagementDeps): EndpointInfo[] {
  return deps.endpointRegistry.listEndpoints();
}

/**
 * Look up one registered endpoint by its exact subject.
 *
 * The lookup is an exact match on the subject string used at registration —
 * there is no case folding, trimming, or wildcard expansion. A subject spelled
 * any other way resolves to `undefined`.
 *
 * @param subject - The endpoint subject to look up
 * @param deps - Injected dependencies
 * @returns The EndpointInfo, or `undefined` when no endpoint is registered
 */
export function executeGetEndpoint(
  subject: string,
  deps: EndpointManagementDeps
): EndpointInfo | undefined {
  return deps.endpointRegistry.getEndpoint(subject);
}

/**
 * Get a single message from the index by ID.
 *
 * @param id - The ULID of the message
 * @param deps - Injected dependencies
 * @returns The indexed message, or null if not found
 */
export function executeGetMessage(id: string, deps: EndpointManagementDeps): IndexedMessage | null {
  return deps.sqliteIndex.getMessage(id);
}

/** An honest, joined view of one message's fate across every place it was routed. */
export interface MessageDetail extends IndexedMessage {
  /**
   * Every indexed row sharing this message id — the real per-endpoint delivery
   * rows plus any synthetic accounting rows (`*`, `adapter:<subject>`). The
   * top-level fields mirror the representative row (see
   * {@link SqliteIndex.getMessage}); `deliveries` exposes the full breakdown.
   */
  deliveries: IndexedMessage[];
}

/**
 * Get the honest, joined detail for a message id: a representative row plus the
 * full per-endpoint delivery breakdown, all joined on the shared envelope id.
 *
 * @param id - The message id (envelope id)
 * @param deps - Injected dependencies
 * @returns The message detail, or null if the id is unknown
 */
export function executeGetMessageDetail(
  id: string,
  deps: EndpointManagementDeps
): MessageDetail | null {
  const representative = deps.sqliteIndex.getMessage(id);
  if (!representative) return null;
  return { ...representative, deliveries: deps.sqliteIndex.getMessageDeliveries(id) };
}

/**
 * Query messages with optional filters and cursor-based pagination.
 *
 * @param filters - Optional query filters (subject, status, from, cursor, limit)
 * @param deps - Injected dependencies
 * @returns Object with messages array and optional nextCursor
 */
export function executeListMessages(
  filters:
    | {
        subject?: string;
        status?: string;
        from?: string;
        cursor?: string;
        limit?: number;
      }
    | undefined,
  deps: EndpointManagementDeps
): { messages: IndexedMessage[]; nextCursor?: string } {
  return deps.sqliteIndex.queryMessages({
    subject: filters?.subject,
    status: filters?.status,
    sender: filters?.from,
    cursor: filters?.cursor,
    limit: filters?.limit,
  });
}

/**
 * Read inbox messages for a specific endpoint, including envelope payloads.
 *
 * Each index row is joined with its envelope file from Maildir (`new/` for
 * unread messages, `failed/` for dead-lettered ones) so consumers receive the
 * actual message content, not just delivery metadata. Inboxes are FIFO:
 * messages are queried oldest-first, so the first page always contains the
 * OLDEST messages and `nextCursor` pages forward toward newer ones — with
 * more unread messages than the page limit, pollers see progress in order
 * and never receive the final result before earlier steps. With `ack: true`,
 * returned unread messages are claimed and completed so they stop appearing
 * in subsequent unread reads.
 *
 * @param subject - The endpoint subject to read inbox for
 * @param options - Optional query filters and ack flag
 * @param deps - Injected dependencies
 * @returns Object with messages array and optional nextCursor
 * @throws If the endpoint is not found
 */
export async function executeReadInbox(
  subject: string,
  options: ReadInboxOptions | undefined,
  deps: EndpointManagementDeps
): Promise<{ messages: InboxMessage[]; nextCursor?: string }> {
  const endpoint = deps.endpointRegistry.getEndpoint(subject);
  if (!endpoint) {
    const error = new Error(`Endpoint not found: ${subject}`);
    (error as Error & { code: string }).code = 'ENDPOINT_NOT_FOUND';
    throw error;
  }

  // A poll counts as activity — keeps the TTL sweeper from reaping an inbox
  // that is being actively drained mid-conversation (M3).
  deps.endpointRegistry.touch(subject);

  const page = deps.sqliteIndex.queryMessages({
    endpointHash: endpoint.subject,
    status: normalizeInboxStatus(options?.status),
    cursor: options?.cursor,
    limit: options?.limit,
    order: 'asc',
  });

  const messages: InboxMessage[] = [];
  for (const message of page.messages) {
    const subdir = maildirSubdirForStatus(message.status);
    const envelope = subdir
      ? await deps.maildirStore.readEnvelope(endpoint.subject, subdir, message.id)
      : null;

    messages.push({
      ...message,
      sender: message.sender ?? envelope?.from ?? null,
      payload: envelope?.payload ?? null,
    });

    if (options?.ack && message.status === 'pending' && envelope) {
      await acknowledgeMessage(endpoint.subject, message.id, deps);
    }
  }

  return { messages, ...(page.nextCursor && { nextCursor: page.nextCursor }) };
}

/**
 * Acknowledge an unread message: claim it from `new/` to `cur/`, complete it
 * (removing the file), and mark the index row `delivered`. A failed claim
 * (e.g. a concurrent consumer won the atomic rename) is a no-op.
 */
async function acknowledgeMessage(
  endpointHash: string,
  messageId: string,
  deps: EndpointManagementDeps
): Promise<void> {
  const claim = await deps.maildirStore.claim(endpointHash, messageId);
  if (!claim.ok) return;
  await deps.maildirStore.complete(endpointHash, messageId);
  deps.sqliteIndex.updateStatus(messageId, endpointHash, 'delivered');
}

/**
 * Map an index status to the Maildir subdirectory holding the envelope file.
 *
 * `delivered` messages have been completed (their file is removed), so they
 * have no readable envelope.
 */
function maildirSubdirForStatus(status: IndexedMessage['status']): 'new' | 'failed' | null {
  switch (status) {
    case 'pending':
      return 'new';
    case 'failed':
      return 'failed';
    case 'delivered':
      return null;
  }
}

/**
 * Normalize Maildir-style (`new`, `cur`), natural-language (`unread`,
 * `read`), and `all` status aliases to the DB vocabulary used by the SQLite
 * index. `all` (like an omitted status) maps to `undefined`, which the
 * index query treats as "no status filter."
 */
function normalizeInboxStatus(status: string | undefined): string | undefined {
  switch (status) {
    case 'new':
    case 'unread':
      return 'pending';
    case 'cur':
    case 'read':
      return 'delivered';
    case 'all':
      return undefined;
    default:
      return status; // 'pending', 'delivered', 'failed', or undefined pass through
  }
}

// --- Dead Letter Queue ---

/**
 * Get dead letters, optionally filtered by endpoint hash.
 *
 * @param options - Optional filtering options
 * @param deps - Injected dependencies
 * @returns Array of dead letter entries
 */
export async function executeGetDeadLetters(
  options: ListDeadOptions | undefined,
  deps: EndpointManagementDeps
): Promise<DeadLetterEntry[]> {
  return deps.deadLetterQueue.listDead(options);
}

// --- Access Rule Management ---

/**
 * Add an access control rule.
 *
 * Delegates to the internal AccessControl module, which
 * persists the rule to `access-rules.json` on disk.
 *
 * @param rule - The access rule to add (from, to, action, priority)
 * @param deps - Injected dependencies
 */
export function executeAddAccessRule(rule: RelayAccessRule, deps: EndpointManagementDeps): void {
  deps.accessControl.addRule(rule);
}

/**
 * Remove the first access control rule matching the given patterns.
 *
 * @param from - The `from` pattern to match
 * @param to - The `to` pattern to match
 * @param deps - Injected dependencies
 */
export function executeRemoveAccessRule(
  from: string,
  to: string,
  deps: EndpointManagementDeps
): void {
  deps.accessControl.removeRule(from, to);
}

/**
 * List all access control rules, sorted by priority (highest first).
 *
 * @param deps - Injected dependencies
 * @returns A shallow copy of the current rules array
 */
export function executeListAccessRules(deps: EndpointManagementDeps): RelayAccessRule[] {
  return deps.accessControl.listRules();
}

// --- Index ---

/**
 * Rebuild the SQLite index from Maildir files on disk.
 *
 * This is the recovery mechanism for index corruption. Drops all
 * existing index data and re-scans all endpoint Maildir directories.
 *
 * @param deps - Injected dependencies
 * @returns The number of messages re-indexed
 */
export async function executeRebuildIndex(deps: EndpointManagementDeps): Promise<number> {
  const endpoints = deps.endpointRegistry.listEndpoints();
  const hashMap = new Map<string, string>();
  for (const ep of endpoints) {
    hashMap.set(ep.subject, ep.subject);
  }
  return deps.sqliteIndex.rebuild(deps.maildirStore, hashMap);
}

// --- Metrics ---

/**
 * Get aggregate metrics from the SQLite index.
 *
 * @param deps - Injected dependencies
 * @returns Relay metrics including total messages, counts by status and subject
 */
export function executeGetMetrics(deps: EndpointManagementDeps): RelayMetrics {
  return deps.sqliteIndex.getMetrics();
}
