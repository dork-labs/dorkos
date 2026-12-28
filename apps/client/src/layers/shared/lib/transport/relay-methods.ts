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
import { responseError } from '../response-error';

/**
 * Run a chat route write on its plain door, and when the server says it widens
 * the route (`chat_route_widens`), send it again to the widening door, which
 * asks the owner first. Any other refusal is thrown as it came.
 *
 * @param plain - The write on its plain door.
 * @param widen - The same write on the widening door.
 */
async function widenWhenRefused(
  plain: () => Promise<unknown>,
  widen: () => Promise<unknown>
): Promise<unknown> {
  try {
    return await plain();
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== 'chat_route_widens') throw err;
    return widen();
  }
}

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
      return (await api.call('relay.list_messages', {
        query: { subject, status, from, cursor, limit },
      })) as { messages: unknown[]; nextCursor?: string };
    },

    async getRelayMessage(messageId: string): Promise<unknown> {
      return await api.call('relay.get_message', { path: { messageId } });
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
      return (await api.call('relay.get_delivery_status', {
        path: { messageId },
      })) as RelayDeliveryReceipt;
    },

    async listRelayEndpoints(): Promise<unknown[]> {
      return (await api.call('relay.list_mailboxes', {})) as unknown[];
    },

    async registerRelayEndpoint(subject: string): Promise<unknown> {
      return await api.call('relay.add_mailbox', { body: { subject } });
    },

    async unregisterRelayEndpoint(subject: string): Promise<{ success: boolean }> {
      return (await api.call('relay.remove_mailbox', { path: { subject } })) as {
        success: boolean;
      };
    },

    async readRelayInbox(
      subject: string,
      opts?: { status?: string; cursor?: string; limit?: number }
    ): Promise<{ messages: unknown[]; nextCursor?: string }> {
      // The document lists the four statuses the route takes; the caller's own type is a string.
      const status = opts?.status as 'pending' | 'delivered' | 'failed' | 'all' | undefined;
      return (await api.call('relay.read_mailbox', {
        path: { subject },
        query: { status, cursor: opts?.cursor, limit: opts?.limit },
      })) as { messages: unknown[]; nextCursor?: string };
    },

    async getRelayMetrics(): Promise<unknown> {
      return await api.call('relay.get_bus_metrics', {});
    },

    async listRelayDeadLetters(filters?: { endpointHash?: string }): Promise<unknown[]> {
      return (await api.call('relay.list_dead_letters', {
        query: { endpointHash: filters?.endpointHash },
      })) as unknown[];
    },

    async listAggregatedDeadLetters(): Promise<{ groups: AggregatedDeadLetter[] }> {
      return (await api.call('relay.group_dead_letters', {})) as {
        groups: AggregatedDeadLetter[];
      };
    },

    async dismissDeadLetterGroup(source: string, reason: string): Promise<{ removed: number }> {
      return (await api.call('relay.remove_dead_letters', { body: { source, reason } })) as {
        removed: number;
      };
    },

    async listRelayConversations(): Promise<{ conversations: RelayConversation[] }> {
      return (await api.call('relay.list_exchanges', {})) as {
        conversations: RelayConversation[];
      };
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

    async getRelayTrace(messageId: string): Promise<{ traceId: string; spans: TraceSpan[] }> {
      return (await api.call('relay.get_message_trace', { path: { messageId } })) as {
        traceId: string;
        spans: TraceSpan[];
      };
    },

    async getRelayDeliveryMetrics(): Promise<DeliveryMetrics> {
      return (await api.call('relay.get_delivery_metrics', {})) as DeliveryMetrics;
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

    async toggleRelayAdapter(id: string, enabled: boolean): Promise<{ ok: boolean }> {
      const operation = enabled ? 'relay.turn_on_connection' : 'relay.turn_off_connection';
      return (await api.call(operation, { path: { id } })) as { ok: boolean };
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
      return (await api.call('relay.add_connection', { body: { type, id, config } })) as {
        ok: boolean;
      };
    },

    async removeRelayAdapter(id: string): Promise<{ ok: boolean }> {
      return (await api.call('relay.remove_connection', { path: { id } })) as { ok: boolean };
    },

    async confirmRelayAdapterReferences(
      id: string,
      fingerprint: string | null
    ): Promise<{ ok: boolean }> {
      const path = { id };
      if (fingerprint === null) {
        return (await api.call('relay.unconfirm_connection_settings', { path })) as { ok: boolean };
      }
      return (await api.call('relay.confirm_connection_settings', {
        path,
        body: { fingerprint },
      })) as { ok: boolean };
    },

    async updateRelayAdapterConfig(
      id: string,
      config: Record<string, unknown>
    ): Promise<{ ok: boolean }> {
      return (await api.call('relay.save_connection', { path: { id }, body: { config } })) as {
        ok: boolean;
      };
    },

    async testRelayAdapterConnection(
      type: string,
      config: Record<string, unknown>
    ): Promise<{ ok: boolean; error?: string; botUsername?: string }> {
      return (await api.call('relay.test_connection', { body: { type, config } })) as {
        ok: boolean;
        error?: string;
        botUsername?: string;
      };
    },

    /** Fetch adapter lifecycle events by adapter instance ID. */
    async getAdapterEvents(adapterId: string, limit?: number): Promise<{ events: AdapterEvent[] }> {
      return (await api.call('relay.list_connection_events', {
        path: { id: adapterId },
        query: { limit },
      })) as { events: AdapterEvent[] };
    },

    /** Get observed chats for an adapter (for chatId picker). */
    async getObservedChats(adapterId: string): Promise<ObservedChat[]> {
      const seen = (await api.call('relay.list_connection_chats', { path: { id: adapterId } })) as {
        chats: ObservedChat[];
      };
      return seen.chats;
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

    // A route that would let more people outside reach the agent is refused here, and
    // sent again to the widening door, which asks the owner first. The server decides.
    async createBinding(input: CreateBindingRequest): Promise<AdapterBinding> {
      const answer = await widenWhenRefused(
        () => api.call('relay.create_binding', { body: input }),
        () => api.call('relay.widen_binding', { body: input })
      );
      return (answer as { binding: AdapterBinding }).binding;
    },

    async deleteBinding(id: string): Promise<void> {
      await api.call('relay.delete_binding', { path: { id } });
    },

    async updateBinding(id: string, updates: UpdateBindingRequest): Promise<AdapterBinding> {
      const answer = await widenWhenRefused(
        () => api.call('relay.update_binding', { path: { id }, body: updates }),
        () => api.call('relay.widen_binding', { body: { bindingId: id, ...updates } })
      );
      return (answer as { binding: AdapterBinding }).binding;
    },

    async testBinding(bindingId: string): Promise<BindingTestResult> {
      return (await api.call('relay.test_binding', {
        path: { id: bindingId },
      })) as BindingTestResult;
    },

    // A move always widens, so it goes straight to the widening door, which asks the owner.
    async moveBinding(id: string, agentId: string): Promise<AdapterBinding> {
      const r = (await api.call('relay.widen_binding', { body: { bindingId: id, agentId } })) as {
        binding: AdapterBinding;
      };
      return r.binding;
    },

    // --- The claim feed (connection-scoping spec §Part 3) ---

    async listUnclaimedChats(status?: UnclaimedChatStatus): Promise<UnclaimedChat[]> {
      const r = (await api.call('relay.list_unclaimed_chats', { query: { status } })) as {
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
      await api.call('relay.ignore_unclaimed_chat', { path: { id } });
    },

    async blockUnclaimedChat(id: string): Promise<void> {
      await api.call('relay.block_unclaimed_chat', { path: { id } });
    },

    async leaveUnclaimedChat(id: string): Promise<void> {
      await api.call('relay.leave_unclaimed_chat', { path: { id } });
    },
  };
}
