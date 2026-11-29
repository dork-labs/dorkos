/**
 * Relay message bus Transport methods factory.
 *
 * @module shared/lib/transport/relay-methods
 */
import type { AdapterListItem, AdapterEvent, AggregatedDeadLetter } from '@dorkos/shared/transport';
import type {
  RelayDeliveryReceipt,
  TraceSpan,
  DeliveryMetrics,
  CatalogEntry,
  RelayConversation,
  AdapterBinding,
  CreateBindingRequest,
  UpdateBindingRequest,
  ObservedChat,
  BindingTestResult,
  UnclaimedChat,
  UnclaimedChatStatus,
  ClaimUnclaimedChatRequest,
  ClaimUnclaimedChatResponse,
} from '@dorkos/shared/relay-schemas';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';
import { createTransportApiClient } from './api-client';
import { fetchJSON, fetchNoContent, buildQueryString } from './http-client';
import { responseError } from '../response-error';

/** Create all Relay methods bound to a base URL. */
export function createRelayMethods(baseUrl: string, getClientId: () => string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // --- Relay Message Bus ---

    async listRelayMessages(filters?: {
      subject?: string;
      status?: string;
      from?: string;
      cursor?: string;
      limit?: number;
    }): Promise<{ messages: unknown[]; nextCursor?: string }> {
      const { subject, from, cursor, limit } = filters ?? {};
      // The document lists the three statuses the route takes; the caller's own type is a string.
      const status = filters?.status as 'new' | 'cur' | 'failed' | undefined;
      return await api.call('relay.listMessages', {
        query: { subject, status, from, cursor, limit },
      });
    },

    async getRelayMessage(id: string): Promise<unknown> {
      return await api.call('relay.getMessages', { path: { id } });
    },

    async sendRelayMessage(opts: {
      subject: string;
      payload: unknown;
      from: string;
      replyTo?: string;
    }): Promise<{
      messageId: string;
      deliveredTo: number;
      receipt?: RelayDeliveryReceipt;
      statusUrl?: string;
    }> {
      return await api.call('relay.createMessages', { body: opts });
    },

    async getRelayDeliveryReceipt(messageId: string): Promise<RelayDeliveryReceipt> {
      return await api.call('relay.getMessagesStatus', { path: { messageId } });
    },

    async listRelayEndpoints(): Promise<unknown[]> {
      return await api.call('relay.listEndpoints', {});
    },

    async registerRelayEndpoint(subject: string): Promise<unknown> {
      return await api.call('relay.createEndpoints', { body: { subject } });
    },

    async unregisterRelayEndpoint(subject: string): Promise<{ success: boolean }> {
      return await api.call('relay.deleteEndpoints', { path: { subject } });
    },

    async readRelayInbox(
      subject: string,
      opts?: { status?: string; cursor?: string; limit?: number }
    ): Promise<{ messages: unknown[]; nextCursor?: string }> {
      // The document lists the four statuses the route takes; the caller's own type is a string.
      const status = opts?.status as 'pending' | 'delivered' | 'failed' | 'all' | undefined;
      return await api.call('relay.listEndpointsInbox', {
        path: { subject },
        query: { status, cursor: opts?.cursor, limit: opts?.limit },
      });
    },

    async getRelayMetrics(): Promise<unknown> {
      return await api.call('relay.getMetrics', {});
    },

    async listRelayDeadLetters(filters?: { endpointHash?: string }): Promise<unknown[]> {
      return await api.call('relay.getDeadLetters', {
        query: { endpointHash: filters?.endpointHash },
      });
    },

    listAggregatedDeadLetters(): Promise<{ groups: AggregatedDeadLetter[] }> {
      return fetchJSON(baseUrl, '/relay/dead-letters/aggregated');
    },

    dismissDeadLetterGroup(source: string, reason: string): Promise<{ dismissed: number }> {
      return fetchJSON(baseUrl, '/relay/dead-letters', {
        method: 'DELETE',
        body: JSON.stringify({ source, reason }),
      });
    },

    listRelayConversations(): Promise<{ conversations: RelayConversation[] }> {
      return fetchJSON(baseUrl, '/relay/conversations');
    },

    // --- Relay Convergence ---

    async sendMessageRelay(
      sessionId: string,
      content: string,
      options?: { clientId?: string; correlationId?: string; cwd?: string }
    ): Promise<{ messageId: string; traceId: string }> {
      const res = await fetch(`${baseUrl}/sessions/${sessionId}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Id': options?.clientId ?? getClientId(),
        },
        credentials: 'include',
        body: JSON.stringify({
          content,
          ...(options?.correlationId ? { correlationId: options.correlationId } : {}),
          ...(options?.cwd ? { cwd: options.cwd } : {}),
        }),
      });
      if (res.status !== 202 && !res.ok) {
        throw await responseError(res);
      }
      return res.json();
    },

    getRelayTrace(messageId: string): Promise<{ traceId: string; spans: TraceSpan[] }> {
      return fetchJSON(baseUrl, `/relay/messages/${messageId}/trace`);
    },

    getRelayDeliveryMetrics(): Promise<DeliveryMetrics> {
      return fetchJSON(baseUrl, '/relay/trace/metrics');
    },

    // --- Relay Adapters ---

    // The three connection lists come in pages (DOR-4982); these read them whole.
    async listRelayAdapters(): Promise<AdapterListItem[]> {
      type Page = { adapters: AdapterListItem[]; nextCursor: string | null };
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('relay.list_connections', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as Page,
        (p) => p.adapters,
        '/relay/adapters'
      );
      return rows;
    },

    toggleRelayAdapter(id: string, enabled: boolean): Promise<{ ok: boolean }> {
      return fetchJSON(baseUrl, `/relay/adapters/${id}/enabled`, {
        method: enabled ? 'PUT' : 'DELETE',
      });
    },

    async getAdapterCatalog(): Promise<CatalogEntry[]> {
      type Page = { entries: CatalogEntry[]; nextCursor: string | null };
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('relay.list_connection_kinds', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as Page,
        (p) => p.entries,
        '/relay/adapters/catalog'
      );
      return rows;
    },

    async addRelayAdapter(
      type: string,
      id: string,
      config: Record<string, unknown>
    ): Promise<{ ok: boolean }> {
      return await api.call('relay.createAdapters', { body: { type, id, config } });
    },

    removeRelayAdapter(id: string): Promise<{ ok: boolean }> {
      return fetchJSON(baseUrl, `/relay/adapters/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },

    confirmRelayAdapterReferences(
      id: string,
      fingerprint: string | null
    ): Promise<{ ok: boolean }> {
      const path = `/relay/adapters/${encodeURIComponent(id)}/confirm-references`;
      if (fingerprint === null) return fetchJSON(baseUrl, path, { method: 'DELETE' });
      return fetchJSON(baseUrl, path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fingerprint }),
      });
    },

    async updateRelayAdapterConfig(
      id: string,
      config: Record<string, unknown>
    ): Promise<{ ok: boolean }> {
      return await api.call('relay.updateAdaptersConfig', { path: { id }, body: { config } });
    },

    async testRelayAdapterConnection(
      type: string,
      config: Record<string, unknown>
    ): Promise<{ ok: boolean; error?: string; botUsername?: string }> {
      return (await api.call('relay.test_adapter_config', { body: { type, config } })) as {
        ok: boolean;
        error?: string;
        botUsername?: string;
      };
    },

    /** Fetch adapter lifecycle events by adapter instance ID. */
    getAdapterEvents(adapterId: string, limit?: number): Promise<{ events: AdapterEvent[] }> {
      const qs = buildQueryString({ limit });
      return fetchJSON(baseUrl, `/relay/adapters/${encodeURIComponent(adapterId)}/events${qs}`);
    },

    /** Get observed chats for an adapter (for chatId picker). */
    getObservedChats(adapterId: string): Promise<ObservedChat[]> {
      return fetchJSON<{ chats: ObservedChat[] }>(
        baseUrl,
        `/relay/adapters/${encodeURIComponent(adapterId)}/chats`
      ).then((r) => r.chats);
    },

    // --- Relay Bindings ---

    async getBindings(): Promise<AdapterBinding[]> {
      type Page = { bindings: AdapterBinding[]; nextCursor: string | null };
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('relay.list_chat_routes', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as Page,
        (p) => p.bindings,
        '/relay/bindings'
      );
      // The server pages newest first; the app has always listed chat routes oldest first.
      return rows.sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
      );
    },

    // Stays hand-written: the generated body makes the defaulted fields (`label`,
    // `enabled`, `roomId` and more) required, where the route lets them out (DOR-5473).
    createBinding(input: CreateBindingRequest): Promise<AdapterBinding> {
      return fetchJSON<{ binding: AdapterBinding }>(baseUrl, '/relay/bindings', {
        method: 'POST',
        body: JSON.stringify(input),
      }).then((r) => r.binding);
    },

    // Stays hand-written: `DELETE /api/relay/bindings/{id}` has no operationId (DOR-5473).
    async deleteBinding(id: string): Promise<void> {
      await fetchJSON<{ ok: boolean }>(baseUrl, `/relay/bindings/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },

    async updateBinding(id: string, updates: UpdateBindingRequest): Promise<AdapterBinding> {
      const answer = await api.call('relay.updateBindings', { path: { id }, body: updates });
      return (answer as { binding: AdapterBinding }).binding;
    },

    // Stays hand-written: `POST /api/relay/bindings/{id}/test` has no operationId (DOR-5473).
    testBinding(bindingId: string): Promise<BindingTestResult> {
      return fetchJSON<BindingTestResult>(
        baseUrl,
        `/relay/bindings/${encodeURIComponent(bindingId)}/test`,
        { method: 'POST' }
      );
    },

    // A move is the route's own PATCH with `{ agentId }` alone; it always waits for the owner.
    async moveBinding(id: string, agentId: string): Promise<AdapterBinding> {
      const r = (await api.call('relay.updateBindings', { path: { id }, body: { agentId } })) as {
        binding: AdapterBinding;
      };
      return r.binding;
    },

    // --- The claim feed (connection-scoping spec §Part 3) ---

    async listUnclaimedChats(status?: UnclaimedChatStatus): Promise<UnclaimedChat[]> {
      const r = (await api.call('relay.getUnclaimedChats', { query: { status } })) as {
        chats: UnclaimedChat[];
      };
      return r.chats;
    },

    async claimUnclaimedChat(
      id: string,
      input: ClaimUnclaimedChatRequest
    ): Promise<ClaimUnclaimedChatResponse> {
      return (await api.call('relay.claim_chat', {
        path: { id },
        body: input,
      })) as ClaimUnclaimedChatResponse;
    },

    async ignoreUnclaimedChat(id: string): Promise<void> {
      await api.call('relay.createUnclaimedChatsIgnore', { path: { id } });
    },

    async blockUnclaimedChat(id: string): Promise<void> {
      await api.call('relay.createUnclaimedChatsBlock', { path: { id } });
    },

    // Stays hand-written: `POST /api/relay/unclaimed-chats/{id}/leave` has no operationId (DOR-5473).
    leaveUnclaimedChat(id: string): Promise<void> {
      return fetchNoContent(baseUrl, `/relay/unclaimed-chats/${encodeURIComponent(id)}/leave`, {
        method: 'POST',
      });
    },
  };
}
