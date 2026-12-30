# Data Fetching Guide

## Overview

This guide covers data fetching patterns in DorkOS. The client uses TanStack Query for server-state management, communicating through the Transport abstraction layer (`HttpTransport` for the browser, phone web app, and desktop renderer). The server exposes Hono routes that delegate to services.

## Key Files

| Concept                  | Location                                                         |
| ------------------------ | ---------------------------------------------------------------- |
| Transport interface      | `packages/shared/src/transport.ts`                               |
| HttpTransport            | `apps/client/src/layers/shared/lib/transport/http-transport.ts`  |
| Generated API client     | `packages/api-client/` (`@dorkos/api-client`)                    |
| TransportContext         | `apps/client/src/layers/shared/model/TransportContext.tsx`       |
| EventStreamProvider      | `apps/client/src/layers/shared/model/event-stream-context.tsx`   |
| Session entity hooks     | `apps/client/src/layers/entities/session/`                       |
| Command entity hooks     | `apps/client/src/layers/entities/command/`                       |
| Permission entity hooks  | `apps/client/src/layers/entities/permissions/`                   |
| Agent entity hooks       | `apps/client/src/layers/entities/agent/`                         |
| Runtime entity hooks     | `apps/client/src/layers/entities/runtime/`                       |
| Relay entity hooks       | `apps/client/src/layers/entities/relay/`                         |
| Binding entity hooks     | `apps/client/src/layers/entities/binding/`                       |
| Tasks entity hooks       | `apps/client/src/layers/entities/tasks/`                         |
| Marketplace entity hooks | `apps/client/src/layers/entities/marketplace/`                   |
| Chat feature hooks       | `apps/client/src/layers/features/chat/model/use-chat-session.ts` |
| Hono routes              | `apps/server/src/routes/`                                        |
| Zod schemas              | `packages/shared/src/schemas.ts`                                 |

## When to Use What

| Scenario                                               | Approach                                                         | Why                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| List/read server data (sessions, etc.)                 | TanStack Query + Transport method                                | Caching, deduplication, background refetch                         |
| Send a chat message (streaming)                        | `useChatSession` hook (trigger + durable stream)                 | Real-time streaming, handles all event types                       |
| Mutate server data (rename session)                    | `useMutation` + Transport method                                 | Automatic cache invalidation, optimistic updates                   |
| Subscribe to a session's real-time state               | Durable WebSocket via `/api/sessions/:id/events` (StreamManager) | Snapshot + gap-free replay + live; multi-client sync               |
| Subscribe to system events (tunnel, relay, extensions) | `useEventSubscription` via `GET /api/events`                     | Single multiplexed connection, replaces per-resource SSE endpoints |
| Static config/health check                             | Transport method (no TanStack Query)                             | One-shot, no caching needed                                        |

## Core Patterns

### Reading Data with TanStack Query

Entity hooks in `apps/client/src/layers/entities/` wrap TanStack Query with Transport calls:

The session list is implemented in `apps/client/src/layers/entities/session/model/query/use-sessions.ts`. It calls the shared `sessionListQueryOptions` factory, reads the window's selected directory and returns `{ sessions, isLoading, isAnswered, activeSessionId, setActiveSession }`, rather than a raw query result. Its cold fetch seeds the cache; `useGlobalSessionStream` keeps that same cache current without a timer poll.

For an agent's sessions, use `useAgentSessions(projectPath)` from `@/layers/entities/session`. It uses the agent's own directory, including child directories, rather than filtering the window's list. A session without a directory belongs to no agent.

**Background-tab optimization:** Polling hooks should avoid refetching in a hidden tab unless their contract requires it. Do not add a poll to `useSessions`: it already has a durable stream.

### Sending Messages

The app uses WebSockets for durable delivery; SSE remains supported for external consumers. `useChatSession` composes `useSessionSubmit` in `apps/client/src/layers/features/chat/model/use-session-submit.ts`. Submission is a trigger-only `postMessage()` call; events arrive through the stream owned by `StreamManager`.

The transport call for an existing session is:

```typescript
import type { Transport } from '@dorkos/shared/transport';

export function postToExistingSession(
  transport: Transport,
  sessionId: string,
  content: string,
  cwd?: string
): Promise<{ sessionId: string }> {
  return transport.postMessage(sessionId, content, cwd);
}
```

The submission hook attaches the stream before posting, then re-targets it if the `202` response names a different canonical session id. It also moves optimistic messages and route state across that rekey. Use the existing hook for that lifecycle; do not recreate the retired callback-based `transport.sendMessage()` API.

### Mutations with Cache Invalidation

```typescript
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';

export function useRenameSession() {
  const transport = useTransport();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      transport.updateSession(id, { title }),
    onSuccess: () => {
      // Invalidate session list so it refetches
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
}
```

#### Never settle caller state from a per-call `onSuccess`/`onError`

`mutate(vars, { onSuccess, onError })` **does not invoke those callbacks if the component unmounts before the mutation settles.** Measured against the installed `@tanstack/react-query` 5.101.1 (DOR-480 review): the promise built from them stays pending forever, so anything awaiting it — an undo handle, a latch, a "message delivered" signal — is stranded, along with whatever closure it retained.

The mutation itself still completes in the `QueryClient`; only the per-call callbacks are skipped. So this is invisible in the happy path and in any test that does not unmount.

When a caller needs to know an outcome, settle from the mutation's own promise:

```typescript
// Wrong — never settles if the component unmounts first
const confirmed = new Promise<boolean>((resolve) => {
  renameMutation.mutate(vars, { onSuccess: () => resolve(true), onError: () => resolve(false) });
});

// Right — the promise belongs to the mutation, not the component
const confirmed = renameMutation.mutateAsync(vars).then(
  () => true,
  () => false
);
```

Two habits that go with it: give the consumer a **rejection arm** (`.then(ok => …, () => restore())`) so an unexpected rejection restores rather than silently eats the work, and remember that a **raw `fetch` in a transport method has no timeout** unless you give it one — `fetchJSON` sets `AbortSignal.timeout(30_000)`, so anything bypassing it (to read an error body, say) silently loses that bound and can hang a caller's latch indefinitely.

### Transport Abstraction

All data fetching goes through the Transport interface — never call `fetch()` directly from components:

```typescript
// ❌ NEVER fetch directly in components
const response = await fetch('/api/sessions');

// ✅ Always use Transport via context
const transport = useTransport();
const sessions = await transport.listSessions();
```

This keeps React code independent of network details and lets tests supply a mock transport.

### Calling the API Through the Generated Client

`@dorkos/api-client` is generated from `docs/api/openapi.json` and typed by operationId: a call names an operation and gets that operation's path, query and body types, and its answer's type. `HttpTransport` methods move onto it one slice at a time; `extension-restart-methods.ts` was the first (DOR-4981). Components still call the `Transport`, never the client.

To add a call:

1. Find the operation's id in `docs/api/openapi.json` (the `operationId` under its path and method), such as `extensions.restart`.
2. In the slice's `*-methods.ts`, take a client bound to the transport's base URL and call the operation:

   ```typescript
   import { createTransportApiClient } from './api-client';

   export function createExtensionRestartMethods(baseUrl: string) {
     const api = createTransportApiClient(baseUrl);
     return {
       async restartExtension(id: string): Promise<void> {
         await api.call('extensions.restart', { path: { id } });
       },
     };
   }
   ```

3. Keep the `Transport` method's signature and the slice's tests as they are. `createTransportApiClient` sends through `fetchResponse` in `http-client.ts`, so the request carries the same cookie, timeout and headers, and a refusal throws the same `ResponseError` as a hand-written call.

Outside the app (a script, a test, another package), `createApiClient({ baseUrl, fetch })` sends with the `fetch` you give it and rejects a non-2xx answer with `ApiProblemError`, whose `problem` is the shared `Problem` type (`@dorkos/shared/problem`).

A call that needs a header of its own passes it in the input: `api.call('computers.get', { headers: { 'X-Client-Id': id } })`. Only headers on `ALLOWED_CALL_HEADERS` in `packages/api-client/src/client.ts` may pass (today just `X-Client-Id`); the client throws before sending anything else, since the request path owns the rest.

Keep these hand-written for now: calls that stream (SSE, WebSocket), upload files (multipart or octet-stream bodies), ask for no cache, or read `ETag`/`304`. Each hand-written method is listed, with its reason, in `transport/__tests__/hand-written-census.json`; the census test fails when one is missing or its reason no longer holds, and `waits-to-move-count` may only fall.

When a route or schema changes, `pnpm docs:export-api` rewrites the API document and then the client (`pnpm api-client:generate`). Commit `packages/api-client/src/generated/` with `docs/api/`: the `openapi-fresh` check fails when either is stale. Never edit the generated files by hand.

### SSE Streaming Protocol

`POST /api/sessions/:id/messages` is trigger-only (`202 { sessionId }`); the turn's events arrive on a separate durable per-session connection. The following is the SSE representation, still supported for external clients:

```
POST /api/sessions/:id/messages
Content-Type: application/json

{ "content": "Hello", "cwd": "/path/to/project" }

Response: 202 { "sessionId": "canonical-id" }

GET /api/sessions/:id/events   (durable SSE — snapshot → replay → live)
event: snapshot
data: {"messages":[...],"inProgressTurn":null,"status":{...},"pendingInteractions":[],"queuedMessages":[],"cursor":42}

id: <sessionId>-<epoch>-<generation>-43
event: text_delta
data: {"seq":43,"type":"text_delta","text":"Hello"}
```

Client-side, `StreamManager` (`layers/shared/lib/transport/stream-manager.ts`) owns the connection, validates frames against `@dorkos/shared/session-stream`, and forwards them to the session stream store. The app uses `WSConnection` on the same path, with JSON `{ event, data, id? }` frames defined in `packages/shared/src/stream-socket.ts`. On reconnect it echoes the full id as `?resume=`; external SSE clients use `Last-Event-ID`. Send the whole id back: the `epoch` names the server process and the `generation` names the projector instance that owns the `seq` counter, and a cursor whose generation no longer matches is answered with a fresh snapshot rather than a replay off the wrong counter.

#### Message Parts

Assistant messages are composed of ordered `MessagePart`s (a discriminated union defined in `packages/shared/src/schemas.ts` → `MessagePartSchema`). The stream-event handlers in `apps/client/src/layers/features/chat/model/stream/` upsert parts in place as events arrive, and renderers in `apps/client/src/layers/features/chat/ui/message/` dispatch on `part.type`.

Top-of-bubble lifecycle parts (`thinking`, `memory_recall`) share a common contract: `isStreaming: true` while the SDK is emitting deltas, flipped `false` on completion to trigger auto-collapse in the renderer. See `ThinkingBlock.tsx` / `MemoryRecallBlock.tsx` and the projection in `apps/client/src/layers/features/chat/model/stream/project-session-turn.ts` for reference wiring.

### Session Sync (Multi-Client)

There is no separate sync mechanism: the durable `GET /api/sessions/:id/events` stream IS the sync. Every subscribed client receives the same snapshot, replay, and live events — including turns triggered by other clients or by the CLI — so there is no re-fetch loop and no file-watcher events to handle.

**Pending-interaction recovery is snapshot-based.** The `snapshot` frame carries `pendingInteractions` (tool approvals, questions, MCP elicitations) with server-authoritative `startedAt`/`remainingMs`, so a switched-away, refreshed, or backgrounded client rebuilds its prompt cards on connect and the countdown resumes rather than resetting (ADR-0264 countdown semantics). Live resolution on any client emits `interaction_resolved`, removing the card everywhere. See [interactive-tools.md → Recovering Pending Interactions](./interactive-tools.md#recovering-pending-interactions).

**Queued-message recovery is snapshot-based too.** The `snapshot` frame also carries `queuedMessages` — messages a caller sent while the session was already busy, waiting their turn in dispatch order (spec `persistent-session-runtime`). This is hydration, not a separate fetch: a window that reconnects mid-turn needs to show what's already queued without waiting for the next `queue_update` event to reveal it.

**A usage limit rides `status.limit`, and it is not a lifecycle phase.** When a turn stops because the session's account ran out of usage, the server folds a `SessionLimit` (`accountId`, `window`, `resetsAt`, `since`, `plan`; `@dorkos/shared/schemas`) onto the session status through a `status_change`, and the `snapshot` carries it too. The lifecycle still reads `error`; "limited" is a display state, so decide what to show with `sessionDisplayState(status)` from `@dorkos/shared/session-stream` rather than testing `limit` yourself. The server keeps the limit in the `session_limits` table, so a reconnect after a restart still sees it. Both sides clear it at the next `turn_start`: `SessionStateProjector` on the server and `projectEvent` in `session-stream-store.ts` on the client. Any new status field that outlives its turn needs the same clear in both places, pinned by a parity test like the one in `session-stream-store.test.ts`. The person also gets one `account.limited` notification per account episode instead of `session.error`.

### Real-Time System Events (Unified SSE Stream)

System-wide events (tunnel status changes, extension reloads, relay activity) use one multiplexed connection. The app uses a WebSocket; the SSE form remains available to external clients.

**Endpoint**: `/api/events` — a WebSocket upgrade in the app, or an SSE `GET` for an external consumer. The server multiplexes tunnel, extensions, and relay events onto this single stream.

**Provider**: `EventStreamProvider` (in `layers/shared/model/event-stream-context.tsx`) delegates to the `StreamManager` singleton's `subscribeEvent` API — generic consumers share the same `/api/events` connection as the session-list stream instead of opening their own. It is mounted once in `main.tsx` and survives React StrictMode double-mounts and Vite HMR cycles.

**Consumer hook**: `useEventSubscription(eventName, handler)` — subscribes to a named event for the lifetime of the calling component. The handler is ref-stabilized, so its identity can change between renders without causing re-subscriptions.

**Available events**:

| Event                | Payload            | Source           |
| -------------------- | ------------------ | ---------------- |
| `tunnel_status`      | `TunnelStatus`     | Tunnel service   |
| `extension_reloaded` | Extension metadata | Extension loader |
| `relay_connected`    | Connection info    | Relay service    |
| `relay_message`      | Message envelope   | Relay service    |
| `relay_backpressure` | Backpressure data  | Relay service    |
| `relay_signal`       | Signal data        | Relay service    |

The same `/api/events` connection also carries the session-list events (`session_upserted` / `session_removed` / `session_status`), but those are owned by `StreamManager`'s session-list stream and bridged into the `['sessions', cwd]` cache by `useGlobalSessionStream` — do not subscribe to them via `useEventSubscription`.

**Example** — invalidating TanStack Query cache on tunnel status changes:

```typescript
// apps/client/src/layers/entities/tunnel/model/use-tunnel-sync.ts
import { useQueryClient } from '@tanstack/react-query';
import { useEventSubscription } from '@/layers/shared/model';
import type { TunnelStatus } from '@dorkos/shared/types';

export function useTunnelSync(): void {
  const queryClient = useQueryClient();

  useEventSubscription('tunnel_status', (data) => {
    queryClient.setQueryData(['tunnel-status'], data as TunnelStatus);
    queryClient.invalidateQueries({ queryKey: ['config'] });
  });
}
```

**Example** — a query that listens for its own events, coalesced, with a slow poll as the safety net (DOR-2909):

```typescript
// apps/client/src/layers/entities/relay/model/use-relay-conversations.ts
export function useRelayConversations(enabled = true) {
  const transport = useTransport();
  const schedule = useCoalescedInvalidation({ coalesceMs: CONVERSATIONS_COALESCE_MS });
  const refresh = () => {
    if (enabled) schedule([{ queryKey: [...RELAY_CONVERSATIONS_KEY] }]);
  };
  useEventSubscription('relay_message', refresh);
  useEventSubscription('relay_signal', refresh);
  useEventSubscription('relay_flow', refresh);
  useEventSubscription('relay_dead_letter', refresh);
  return useQuery({
    queryKey: [...RELAY_CONVERSATIONS_KEY],
    queryFn: () => transport.listRelayConversations(),
    enabled,
    refetchInterval: CONVERSATIONS_BACKSTOP_MS,
  });
}
```

Put the subscription in the hook that owns the query, so the list stays live on every surface that shows it. A poll stays only as a backstop for changes no event announces, and `QUERY_TIMING.EVENT_BACKSTOP_REFETCH_MS` is the default for that.

> **Migration note**: The unified stream replaced the per-resource streams (`/api/tunnel/stream`, `/api/extensions/events`, `/api/relay/stream`), which are gone, and the per-endpoint SSE hooks that each opened a dedicated HTTP connection. A new connection gets the current `tunnel_status` in its opening frames (never an agent's connection). Use `useEventSubscription('event_name', handler)` instead for all system-wide events. The per-session durable stream (`GET /api/sessions/:id/events`) is owned by `StreamManager` — do not open ad-hoc per-session streams.

### ETag Caching on Messages

The `GET /api/sessions/:id/messages` endpoint supports `If-None-Match` / `304` for efficient polling:

```typescript
// HttpTransport handles ETags automatically
// TanStack Query's refetchInterval triggers periodic checks
// Server returns 304 when content hasn't changed, saving bandwidth
```

### Debouncing Fetches with useDeferredValue

For rapid navigation, `useDeferredValue` lets the preview follow the selection without making its work block the input. It does not promise a fixed debounce interval:

```typescript
// Simplified from apps/client/src/layers/features/command-palette/model/use-preview-data.ts
import { useDeferredValue, useMemo } from 'react';
import { useAgentSessions } from '@/layers/entities/session';
import { useMeshAgentHealth } from '@/layers/entities/mesh';

export function usePreviewData(agentId: string, agentCwd: string) {
  const deferredAgentId = useDeferredValue(agentId);
  const { sessions } = useAgentSessions(agentCwd);
  const { data: health } = useMeshAgentHealth(deferredAgentId || null);
  const recentSessions = useMemo(() => sessions.slice(0, 3), [sessions]);
  return { sessionCount: sessions.length, recentSessions, health: health ?? null };
}
```

Use a separate timer-based debounce when a request must wait for a specified quiet interval.

### Data Aggregation Hooks

The preview above composes domain hooks and derives its recent list with `useMemo`. Keep session membership in `useAgentSessions`; a preview must not duplicate that rule with `sessions.filter(s => s.cwd === agentCwd)`.

### Multi-Source Derived Hooks (Feature Flags + Server State)

Keep runtime support, server availability and permission resolution separate. `useAgentToolStatus()` is not a current hook; use the resolved permission response and runtime capability hooks instead. A view can combine their data without inventing another permission state:

```typescript
import { useAgentPermissions } from '@/layers/entities/permissions';
import { useCapabilitiesForRuntime } from '@/layers/entities/runtime';

export function usePermissionView(agentId: string | undefined, runtime: string) {
  const permissions = useAgentPermissions(agentId);
  const capabilities = useCapabilitiesForRuntime(runtime);
  return {
    permissions: permissions.data,
    permissionsLoading: permissions.isLoading,
    supportsManagedServers: capabilities?.supportsManagedMcpServers,
  };
}
```

`supportsManagedMcpServers` controls whether you can add a server. Neither it nor `supportsMcp` tells you whether an agent can call DorkOS tools.

The response already includes each area's resolved state and its source. Preserve `undefined` while runtime support is loading; do not turn an unknown answer into an Allowed permission or a server-disabled feature. See [the permission control pattern](design-system.md#permission-override-pattern-permissionspage-permissionstab).

### Pre-loading Data with staleTime

Set `staleTime` on the query that owns the data. Do not assume every exported hook accepts query options: `useSessions()` has no options parameter, and `useRegisteredAgents(filters)` takes agent filters rather than a `staleTime` override.

For example, `apps/client/src/layers/entities/runtime/model/use-runtime-capabilities.ts` sets `staleTime: Infinity` because the capability map lasts for the server process. Explicit invalidation still refreshes it. `apps/client/src/layers/entities/mesh/model/use-mesh-agents.ts` sets a 30-second stale time for its registry query. Reuse each domain's query key and options instead of starting an independent cache entry for the same data.

## Anti-Patterns

```typescript
// ❌ NEVER bypass Transport to call fetch() directly
async function getSessions() {
  const res = await fetch('/api/sessions'); // Bypasses the Transport seam and its request policies
  return res.json();
}

// ✅ Always go through Transport
function useSessions() {
  const transport = useTransport();
  return useQuery({
    queryKey: ['sessions'],
    queryFn: () => transport.listSessions(), // Uses the shared request policy and supports mock transports
  });
}
```

```typescript
// ❌ Don't forget to invalidate queries after mutations
const mutation = useMutation({
  mutationFn: (id: string) => transport.approveTool(sessionId, id),
  // Missing onSuccess — UI shows stale approval state
});

// ✅ Always invalidate affected queries
const mutation = useMutation({
  mutationFn: (id: string) => transport.approveTool(sessionId, id),
  onSuccess: () => {
    queryClient.invalidateQueries({ queryKey: ['messages', sessionId] });
  },
});
```

```typescript
// ❌ Don't use hardcoded query keys
useQuery({ queryKey: ['sessions'], ... });
useQuery({ queryKey: ['sessions'], ... }); // Duplicate, easy to drift

// ✅ Use consistent key patterns across entity hooks
// All session queries use ['sessions', ...params] prefix
// All command queries use ['commands', ...params] prefix
```

## Troubleshooting

### "TypeError: transport.listSessions is not a function"

**Cause**: Component rendered outside `TransportProvider` context.
**Fix**: Ensure your component tree is wrapped with `TransportProvider`. In tests, use `createMockTransport()` from `@dorkos/test-utils`.

### Stale data after creating a session

**Cause**: TanStack Query cache not invalidated after mutation.
**Fix**: Add `onSuccess` to invalidate the `['sessions']` query key.

### SSE connection drops silently

**Cause**: Network interruption or server restart.
**Fix**: `StreamManager` reconnects the durable session stream automatically; `Last-Event-ID` replays missed events gap-free, and an unservable cursor (e.g., after a server restart) falls back to a fresh snapshot.

For system-wide SSE events (tunnel, relay, extensions), reconnection is handled automatically by the shared `/api/events` connection owned by `StreamManager` — individual consumer hooks do not need to manage reconnection. The underlying `WSConnection` includes exponential backoff, a silence watchdog, and page-visibility release (drops the socket when the tab is hidden, reconnects — resuming from its cursor — when it comes back).

### Messages endpoint returns 304 but UI is stale

**Cause**: ETag mismatch between cached and actual content.
**Fix**: Force refetch by invalidating the query: `queryClient.invalidateQueries({ queryKey: ['messages', sessionId] })`.

## Agent Entity Hooks

The agent entity layer (`entities/agent/`) provides hooks for agent identity, independent of Mesh. These work whenever a `.dork/agent.json` file exists in the working directory.

### Query Key Factory

```typescript
// apps/client/src/layers/entities/agent/api/queries.ts
export const agentKeys = {
  all: ['agents'] as const,
  byPath: (path: string) => ['agents', 'byPath', path] as const,
  resolved: (paths: string[]) => ['agents', 'resolved', ...paths] as const,
};
```

### useCurrentAgent

Fetches the agent manifest for a working directory. Returns `null` when no agent is registered. Uses a 60-second stale time since agent config changes infrequently.

```typescript
// apps/client/src/layers/entities/agent/model/use-current-agent.ts
export function useCurrentAgent(cwd: string | null) {
  const transport = useTransport();
  return useQuery<AgentManifest | null>({
    queryKey: agentKeys.byPath(cwd ?? ''),
    queryFn: () => transport.getAgentByPath(cwd!),
    enabled: !!cwd,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
  });
}
```

### useUpdateAgent

Mutation with optimistic updates. Reverts to previous data on error.

```typescript
// apps/client/src/layers/entities/agent/model/use-update-agent.ts
export function useUpdateAgent() {
  const transport = useTransport();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (opts: { path: string; updates: Partial<AgentManifest> }) =>
      transport.updateAgentByPath(opts.path, opts.updates),
    onMutate: async ({ path, updates }) => {
      await queryClient.cancelQueries({ queryKey: agentKeys.byPath(path) });
      const previous = queryClient.getQueryData<AgentManifest | null>(agentKeys.byPath(path));
      if (previous) {
        queryClient.setQueryData(agentKeys.byPath(path), { ...previous, ...updates });
      }
      return { previous };
    },
    onError: (_err, { path }, context) => {
      if (context?.previous) {
        queryClient.setQueryData(agentKeys.byPath(path), context.previous);
      }
    },
    onSettled: (_data, _err, { path }) => {
      queryClient.invalidateQueries({ queryKey: agentKeys.byPath(path) });
    },
  });
}
```

### useResolvedAgents

Batch-resolves agents for multiple paths in a single request. Used by DirectoryPicker to show agent names in recents.

```typescript
// apps/client/src/layers/entities/agent/model/use-resolved-agents.ts
export function useResolvedAgents(paths: string[]) {
  const transport = useTransport();
  return useQuery({
    queryKey: agentKeys.resolved(paths),
    queryFn: () => transport.resolveAgents(paths),
    enabled: paths.length > 0,
    staleTime: 60_000,
  });
}
```

## Session Entity: useModels

Available models are fetched via `useModels({ sessionId?, runtime?, account? })` in `entities/session/`. The catalog depends on the runtime, the session and who pays for it (a session on DorkOS credits sees only what credits serve), so the query is scoped by all of them. The query definition lives in `modelsQueryOptions`, shared by `useModels` and any batch reader (`useQueries`), so the key and fetcher cannot drift into two caches. Models rarely change, so `staleTime` is 30 minutes:

```typescript
// apps/client/src/layers/entities/session/model/query/use-models.ts
import { MODELS_KEY } from '@/layers/shared/lib';

export function modelsQueryOptions(transport: Transport, opts?: ModelsQueryScope) {
  const { sessionId, runtime, account, cwd } = opts ?? {};
  return {
    queryKey: [
      ...MODELS_KEY,
      runtime ?? null,
      sessionId ?? null,
      account ?? null,
      cwd ?? null,
    ] as const,
    queryFn: () => transport.getModels({ sessionId, runtime, account, cwd }),
    staleTime: 30 * 60 * 1000,
  };
}
```

`GET /api/models` (`models.get`, `services/core/runtime-doors/runtime-menu-capabilities.ts`) resolves `?runtime=` > `?sessionId=` > the registry default and returns that runtime's `getSupportedModels()`. Pass `runtime` for a session that has not started: the server has no row to resolve its `sessionId` against yet.

## Session Entity: useSubagents

Available subagents are fetched via `useSubagents()` in `entities/session/`. Same non-blocking pattern as `useModels()` — long `staleTime` (30 minutes) since subagent sets rarely change between sessions:

```typescript
// apps/client/src/layers/entities/session/model/query/use-subagents.ts
export function useSubagents(sessionId?: string) {
  const transport = useTransport();
  return useQuery<SubagentInfo[]>({
    queryKey: ['subagents', sessionId ?? null],
    queryFn: () => transport.getSubagents({ sessionId }),
    staleTime: 30 * 60 * 1000,
  });
}
```

`GET /api/subagents` (`subagents.list`, the same file) asks the runtime that owns `sessionId`, or the default runtime when there is none. Values are cached by `RuntimeCache` and refreshed on `reloadPlugins()`.

## Session Chat Store (Zustand)

Per-session chat state is stored in a global Zustand store (`useSessionChatStore`) rather than in component state. This decouples chat state from the React component lifecycle so sessions can stream concurrently, resume instantly on switch, and expose background activity indicators in the sidebar.

**File:** `apps/client/src/layers/entities/session/model/stream/session-chat-store.ts`

### Why Zustand here instead of TanStack Query

TanStack Query manages _server state_ (sessions list, messages, models). The session chat store manages _client-side streaming state_ that doesn't come from an API response:

| State                                     | Managed by            |
| ----------------------------------------- | --------------------- |
| Session list, message history             | TanStack Query        |
| Streaming messages, tool call parts       | `useSessionChatStore` |
| Input drafts, status (`idle`/`streaming`) | `useSessionChatStore` |
| Unseen activity badges (sidebar)          | `useSessionChatStore` |

### API

The store is keyed by `sessionId`. All actions auto-initialize a session entry if one doesn't exist:

```typescript
const { initSession, destroySession, updateSession, getSession } = useSessionChatStore.getState();
```

**Selectors (prefer granular over full-state):**

```typescript
// Full session state — re-renders on any field change
const state = useSessionChatState(sessionId);

// Granular selectors — fewer re-renders
const messages = useSessionMessages(sessionId);
const status = useSessionStatus(sessionId);
```

### LRU eviction

The store retains at most 20 sessions (`MAX_RETAINED_SESSIONS`). When a new session is initialized and the limit is exceeded, the oldest `idle` sessions are evicted. Active sessions (`status !== 'idle'`) are never evicted.

### Mount generation

Each `initSession` call increments a monotonic `mountGeneration` counter. Stale closures captured by a previous component instance for the same session ID detect their staleness by comparing generation values and drop their writes rather than corrupting the new session's state.

## Runtime Entity Hooks

The runtime entity layer (`entities/runtime/`) provides hooks for querying runtime capabilities. These are static for the server's lifetime, so `staleTime: Infinity` prevents unnecessary refetches.

### useRuntimeCapabilities

Fetches capability flags for all registered runtimes via `transport.getCapabilities()`.

```typescript
// apps/client/src/layers/entities/runtime/model/use-runtime-capabilities.ts
export function useRuntimeCapabilities() {
  const transport = useTransport();

  return useQuery({
    queryKey: ['capabilities'],
    queryFn: () => transport.getCapabilities(),
    staleTime: Infinity,
  });
}
```

### useDefaultCapabilities

Convenience hook that returns the default runtime's capability flags. Returns `undefined` while loading.

```typescript
// apps/client/src/layers/entities/runtime/model/use-runtime-capabilities.ts
export function useDefaultCapabilities(): RuntimeCapabilities | undefined {
  const { data } = useRuntimeCapabilities();
  if (!data) return undefined;
  return data.capabilities[data.defaultRuntime];
}
```

## Relay Entity Hooks

When `DORKOS_RELAY_ENABLED` is true, additional entity hooks are available for message tracing and delivery metrics.

### useMessageTrace

Fetches trace spans for a specific Relay message. The query is disabled when `messageId` is null.

```typescript
// apps/client/src/layers/entities/relay/model/use-message-trace.ts
import { useQuery } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';

export function useMessageTrace(messageId: string | null) {
  const transport = useTransport();

  return useQuery({
    queryKey: ['relay', 'trace', messageId],
    queryFn: () => transport.getRelayTrace(messageId!),
    enabled: !!messageId,
    staleTime: 30_000,
  });
}
```

### useDeliveryMetrics

Fetches aggregate delivery metrics for the Relay system with automatic 30-second refresh.

```typescript
// apps/client/src/layers/entities/relay/model/use-delivery-metrics.ts
import { useQuery } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';

export function useDeliveryMetrics() {
  const transport = useTransport();

  return useQuery({
    queryKey: ['relay', 'metrics'],
    queryFn: () => transport.getRelayDeliveryMetrics(),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
}
```

### useAdapterEvents

Fetches lifecycle events for a specific adapter instance with 5-second polling. Disabled when `adapterId` is null. Used by `AdapterEventLog` to display real-time adapter activity.

```typescript
// apps/client/src/layers/entities/relay/model/use-adapter-events.ts
import { useQuery } from '@tanstack/react-query';
import { useTransport } from '@/layers/shared/model';
import type { AdapterEvent } from '@dorkos/shared/transport';

export function useAdapterEvents(adapterId: string | null) {
  const transport = useTransport();
  return useQuery<{ events: AdapterEvent[] }>({
    queryKey: ['relay', 'adapters', adapterId, 'events'],
    queryFn: () => transport.getAdapterEvents(adapterId!),
    enabled: !!adapterId,
    refetchInterval: 5_000,
  });
}
```

Also exports `AdapterEventMetadata` — a typed interface for parsed event metadata used by the `AdapterEventLog` UI component.

## Binding Entity Hooks

Adapter-agent bindings represent routing rules that connect Relay adapters to DorkOS agents. The binding entity layer (`entities/binding/`) provides hooks for the full CRUD lifecycle.

### Query Key Pattern

Bindings use a simple constant for query keys (contrast with the factory pattern used by agent entity hooks):

```typescript
// apps/client/src/layers/entities/binding/model/use-bindings.ts
export const BINDINGS_QUERY_KEY = ['relay', 'bindings'] as const;
```

All mutation hooks import this constant and call `queryClient.invalidateQueries({ queryKey: [...BINDINGS_QUERY_KEY] })` on success, ensuring the binding list stays fresh after any CRUD operation.

### useBindings

Fetches all configured adapter-agent bindings.

```typescript
// apps/client/src/layers/entities/binding/model/use-bindings.ts
export function useBindings() {
  const transport = useTransport();
  return useQuery({
    queryKey: [...BINDINGS_QUERY_KEY],
    queryFn: () => transport.getBindings(),
  });
}
```

### useCreateBinding

Creates a new adapter-agent binding. Invalidates the bindings cache on success.

```typescript
// apps/client/src/layers/entities/binding/model/use-create-binding.ts
export function useCreateBinding() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateBindingRequest) => transport.createBinding(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...BINDINGS_QUERY_KEY] });
    },
  });
}
```

### useUpdateBinding

Updates mutable fields on an existing binding. The update payload is typed as `UpdateBindingRequest` from `@dorkos/shared/relay-schemas` — the same Zod schema the server PATCH route validates with — covering `sessionStrategy`, `label`, `permissionMode`, `chatId`, `channelType`, `canInitiate`, `canReply`, `canReceive`, and `enabled`. `chatId`/`channelType` accept `null` to clear the chat filter (JSON drops `undefined`, so `null` is the only wire-safe clear). Invalidates the bindings cache on success.

```typescript
// apps/client/src/layers/entities/binding/model/use-update-binding.ts
export function useUpdateBinding() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, updates }: { id: string; updates: UpdateBindingRequest }) =>
      transport.updateBinding(id, updates),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...BINDINGS_QUERY_KEY] });
    },
  });
}
```

### useDeleteBinding

Deletes a binding by ID. Invalidates the bindings cache on success.

```typescript
// apps/client/src/layers/entities/binding/model/use-delete-binding.ts
export function useDeleteBinding() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => transport.deleteBinding(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...BINDINGS_QUERY_KEY] });
    },
  });
}
```

### Usage Pattern

Feature components compose multiple binding hooks. For example, `BindingList` in `features/relay/ui/`:

```typescript
const { data: bindings = [], isLoading } = useBindings();
const { mutate: deleteBinding } = useDeleteBinding();
const { mutate: updateBinding } = useUpdateBinding();
```

## Tasks Entity Hooks

The tasks entity layer (`entities/tasks/`) provides hooks for task scheduling and run data. These are consumed by the Tasks feature (`features/tasks/`) to power the schedule list, run history, and task creation dialogs.

### useTasks / useCreateTask / useUpdateTask / useDeleteTask / useTriggerTask

CRUD and trigger hooks for the Tasks scheduler. All mutations invalidate the `['tasks']` query key on success.

```typescript
// apps/client/src/layers/entities/tasks/model/use-tasks.ts
export function useTasks(enabled = true) {
  const transport = useTransport();
  return useQuery({
    queryKey: ['tasks'],
    queryFn: () => transport.listTasks(),
    enabled,
  });
}

export function useCreateTask() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTaskInput) => transport.createTask(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['tasks'] }),
  });
}
```

`enabled` is driven by `useTasksEnabled()` — a config flag that gates the Tasks feature entirely. Pass `enabled={false}` when Tasks is disabled to skip the query.

### useTaskTemplates

Fetches built-in and user-defined task templates. Used to pre-populate `CreateTaskDialog` from the template gallery.

```typescript
// apps/client/src/layers/entities/tasks/model/use-task-templates.ts
export function useTaskTemplates() {
  const transport = useTransport();
  return useQuery({
    queryKey: ['tasks', 'templates'],
    queryFn: () => transport.getTemplates(),
  });
}
```

### useTaskRuns / useTaskRun / useCancelTaskRun / useActiveTaskRunCount

Hooks for task execution history. `useTaskRuns(taskId)` fetches the run list for a specific task. `useActiveTaskRunCount()` is a lightweight selector used by the sidebar badge.

## Marketplace Entity Hooks

The marketplace entity layer (`entities/marketplace/`) provides hooks for browsing, installing, and managing DorkOS marketplace packages. All hooks follow the same Transport-through-TanStack-Query pattern as other entities. Query keys are defined in `api/query-keys.ts`.

### useMarketplacePackages / useMarketplacePackage

Fetch all packages from enabled sources (aggregated) or a single package by name.

```typescript
// apps/client/src/layers/entities/marketplace/model/use-marketplace-packages.ts
export function useMarketplacePackages() {
  const transport = useTransport();
  return useQuery({
    queryKey: marketplaceKeys.packages(),
    queryFn: () => transport.listMarketplacePackages(),
  });
}

// apps/client/src/layers/entities/marketplace/model/use-marketplace-package.ts
export function useMarketplacePackage(name: string | null) {
  const transport = useTransport();
  return useQuery({
    queryKey: marketplaceKeys.package(name ?? ''),
    queryFn: () => transport.getMarketplacePackage(name!),
    enabled: !!name,
  });
}
```

### useMarketplaceSources / useAddMarketplaceSource / useRemoveMarketplaceSource

CRUD hooks for marketplace sources. Mutations invalidate the sources and packages caches.

```typescript
export function useMarketplaceSources() {
  const transport = useTransport();
  return useQuery({
    queryKey: marketplaceKeys.sources(),
    queryFn: () => transport.listMarketplaceSources(),
  });
}
```

### useInstallPackage / useUninstallPackage

Mutation hooks for the install/uninstall pipeline. Each invalidates the installed-packages cache and the package query on success. An install also marks the update check stale (`refetchType: 'none'`), so the next view that mounts re-checks without an install setting off a sweep.

`useInstallPackage` in `apps/client/src/layers/entities/marketplace/model/use-install-package.ts` accepts `{ name, options?: InstallOptions }` and calls `transport.installMarketplacePackage(name, options)`. Reuse this hook: it invalidates the installed list, package detail, browse list and commands, refreshes stale disclosure previews on refusal, and marks update checks stale without launching a sweep. The old `transport.installPackage(opts)` method is not part of the current Transport.

### useInstalledPackages

Lists packages currently installed in `~/.dork/plugins/` and `~/.dork/agents/`.

```typescript
export function useInstalledPackages() {
  const transport = useTransport();
  return useQuery({
    queryKey: marketplaceKeys.installed(),
    queryFn: () => transport.listInstalledPackages(),
  });
}
```

### useInstalledUpdates / useApplyUpdates / useApplyingInstallPaths

`useInstalledUpdates(projectPath?, { enabled })` reads `GET /api/marketplace/updates`: one check per installation in view, keyed by `installPath` (the key the installed list's rows carry). Every consumer of one view shares the one request. The check reaches out to every package's source, so it is fresh for 10 minutes (`UPDATE_CHECK_STALE_MS`), never refetches on focus or reconnect, and never retries on its own.

`useApplyUpdates()` sends `POST /api/marketplace/updates` for a non-empty list of `targets` (the transport requires one, so the app never sends an unnamed "update everything"). Each target is `{ installPath, latestVersion, disclosed }` straight from the check the confirm step rendered; the server refuses the whole apply with `precondition_failed` if either moved, and the hook then invalidates the check so the next confirm shows what the new version runs now (DOR-2306). On success it patches the cached check from the answer instead of re-running it: an applied installation becomes `current` at `applied.version`, any other returned check replaces the cached one as given; it stays pending until the installed list has refreshed. It opts out of the shared failure toast (`meta.suppressErrorToast`) because its caller owns the report: `useApplyUpdatesWithToast` chains each apply's own `mutateAsync` promise, which settles even when applies overlap or the view unmounts, where per-call `mutate(…, { onSuccess })` callbacks would be skipped. `useApplyingInstallPaths()` reads every in-flight apply through `useMutationState` on the `marketplaceKeys.applyUpdates()` mutation key, so several rows can each show their own progress.

```typescript
export function useApplyUpdates() {
  const transport = useTransport();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: marketplaceKeys.applyUpdates(),
    mutationFn: (opts: ApplyUpdatesOptions) => transport.applyMarketplaceUpdates(opts),
    meta: { suppressErrorToast: true },
    onSuccess: (result) => {
      /* patch marketplaceKeys.updates() from result.checks; invalidate installed + commands */
    },
  });
}
```

### usePermissionPreview

`usePermissionPreview(name, options?)` in `apps/client/src/layers/entities/marketplace/model/use-permission-preview.ts` calls `transport.previewMarketplacePackage(name, installOptions)` and returns a `MarketplacePackageDetail` query containing the preview. It accepts `{ enabled?, ...InstallOptions }`; the source, marketplace and project scope are included in the query key. The query is disabled for a null name or `enabled: false`, has a 30-second stale time and uses `networkMode: 'always'` so a lost internet connection does not pause a localhost consent check. `InstallConfirmationDialog` consumes this result before installation.

## Agent Entity: useMcpConfig

Fetches MCP server entries from `.mcp.json` (or a runtime's equivalent) in a given project directory, optionally scoped to one runtime. Returns `{ servers: McpServerEntry[] }`. Disabled when `projectPath` is null (e.g., no active working directory). Uses 30-second stale time.

```typescript
// apps/client/src/layers/entities/agent/model/use-mcp-config.ts
export function useMcpConfig(projectPath: string | null, runtime?: string | null) {
  const transport = useTransport();
  return useQuery<McpConfigResponse>({
    queryKey: ['mcp-config', projectPath, runtime ?? null],
    queryFn: () => transport.getMcpConfig(projectPath!, { runtime: runtime ?? undefined }),
    enabled: !!projectPath,
    staleTime: 30_000,
  });
}
```

The optional `runtime` param scopes the list to the runtime that owns the agent, so a Codex agent sees its own servers rather than the default runtime's, and keys the cache so switching runtime refetches instead of serving a stale list. Used by `AgentMcpServers` (`layers/features/agent-settings/`) — the managed-MCP-server UI behind an agent profile's MCP servers page — alongside the sibling `useAgentMcpServers` hook, which layers live per-server status (connected/error/pending) onto this entry list by server `name`.

## References

- [State Management Guide](./state-management.md) - When to use TanStack Query vs Zustand
- [Architecture Guide](./architecture.md) - Transport interface and hexagonal architecture
- [API Reference](./api-reference.md) - OpenAPI spec for all endpoints
- [TanStack Query Documentation](https://tanstack.com/query/latest) - Official docs
