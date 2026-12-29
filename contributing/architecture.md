# DorkOS Architecture

> **Sync note:** A condensed, user-facing version of this guide is published on the docs site at `docs/contributing/architecture.mdx`. When you change the architecture here, update that page too so the two do not drift.

For the current cross-system boundaries, use [the system architecture guide](system-architecture.md). Its [Cloud-hosted Community view](system-architecture.md#cloud-hosted-communities-management-and-content-paths) distinguishes optional hosting management from Community content authority. Its [runtime tools view](system-architecture.md#runtime-tools-and-room-publication) distinguishes internal turn-scoped MCP from external `/mcp`.

## Overview

Start with [the system architecture map](system-architecture.md) for deployment boundaries, protocols, replaceable interfaces, Community, Cloud, and marketplace delivery. This guide covers local implementation details.

DorkOS uses a hexagonal (ports & adapters) architecture centered on a **Transport** abstraction layer. The React client reaches the Hono server through `HttpTransport`, with durable streams over WebSocket (ADR 260805-041016).

The browser, phone web app, and desktop renderer share this path. The desktop shell manages its local server. Independent Community has its own browser and Hono service; it is not another Transport implementation for the local app.

## Core Abstraction: Transport Interface

The `Transport` interface (`packages/shared/src/transport.ts`) defines all client-server communication methods organized into logical groups:

```
Transport
  -- Session Management --
  listSessions(cwd?)             -> Session[]
  getSession(id, cwd?)           -> Session
  updateSession(id, opts, cwd?)  -> SessionUpdateResponse  # Session + optional
                                 # permissionModePendingUntilNextTurn (202): a stricter
                                 # mode is saved but the running reply kept the old one
  getMessages(sessionId, cwd?)   -> { messages: HistoryMessage[] }
  getSessionSnapshot(sessionId, cwd?) -> SessionSnapshot
  subscribeSession(sessionId, sinceCursor?, cwd?, signal?) -> AsyncIterable<SessionEvent>
  subscribeSessionList()         -> AsyncIterable<SessionListEvent>
  postMessage(id, content, cwd?, options?) -> { sessionId }   # trigger-only, 202
                                          # options: { clientMessageId?, uiState? }
  approveTool(sessionId, toolCallId)  -> { ok: boolean }
  denyTool(sessionId, toolCallId, reason?) -> { ok: boolean }
  submitAnswers(sessionId, toolCallId, answers) -> { ok: boolean }
  stopTask(sessionId, taskId)         -> { success: boolean, taskId: string }
  interruptSession(sessionId)         -> { ok: boolean }
  getTasks(sessionId, cwd?)           -> { tasks: TaskItem[] }

  -- Server / Config --
  health()                   -> HealthResponse
  getConfig()                -> ServerConfig
  updateConfig(patch)        -> void
  getModels(opts?)           -> ModelOption[]          # opts: { sessionId?, runtime?, account?, cwd? }
  getSubagents(opts?)        -> SubagentInfo[]         # opts: { sessionId? }
  getCapabilities()          -> { capabilities: Record<string, RuntimeCapabilities>, defaultRuntime: string }
  startTunnel()              -> { url: string }
  stopTunnel()               -> void
  browseDirectory(path?, showHidden?) -> BrowseDirectoryResponse
  getDefaultCwd()            -> { path: string }
  getCommands(refresh?, cwd?) -> CommandRegistry
  listFiles(cwd)             -> FileListResponse
  getGitStatus(cwd?)         -> GitStatusResponse | GitStatusError

  -- Tasks Scheduler --
  listSchedules / createSchedule / updateSchedule / deleteSchedule
  triggerSchedule / listRuns / getRun / cancelRun

  -- Relay Message Bus --
  listRelayMessages / getRelayMessage / sendRelayMessage
  listRelayEndpoints / registerRelayEndpoint / unregisterRelayEndpoint
  readRelayInbox / getRelayMetrics / listRelayDeadLetters / listRelayConversations
  sendMessageRelay / getRelayTrace / getRelayDeliveryMetrics
  -- Note: sendMessageRelay is available for external adapter integration only.
  -- The web client always uses postMessage + the durable session event stream.

  -- Relay Adapters --
  listRelayAdapters / toggleRelayAdapter / getAdapterCatalog
  addRelayAdapter / removeRelayAdapter / updateRelayAdapterConfig / testRelayAdapterConnection

  -- Relay Adapter Events --
  getAdapterEvents(adapterId, limit?)

  -- Relay Bindings --
  getBindings / createBinding / deleteBinding / updateBinding

  -- Mesh Agent Discovery --
  listMeshAgents / getMeshAgent
  registerMeshAgent / updateMeshAgent / unregisterMeshAgent
  denyMeshAgent / listDeniedMeshAgents / clearMeshDenial

  -- Mesh Observability --
  getMeshStatus / getMeshAgentHealth / sendMeshHeartbeat

  -- Mesh Topology --
  getMeshTopology / updateMeshAccessRule / getMeshAgentAccess

  -- File Uploads --
  uploadFiles(files, cwd, onProgress?) -> UploadResult[]

  -- Agent Identity --
  getAgentByPath(cwd)        -> AgentManifest | null
  initAgent(cwd, name?, description?, runtime?) -> AgentManifest
  updateAgentByPath(cwd, updates) -> AgentManifest
  resolveAgents(paths)       -> Record<string, AgentManifest | null>
```

### Key Design Decision: Trigger + Durable Stream

There is no separate `Transport.createSession`: the first message creates a session, and says so with `create: true` (an id the server does not know is otherwise a `404 session_not_found`, so a stale id never starts a stranger session, DOR-2712). A new Claude Code session is launched under the id the client chose, so that id addresses it for its whole life. `postMessage` is trigger-only: it starts the turn and resolves to the canonical session id (ADR-0264). Delivery happens on the durable session event stream — `getSessionSnapshot` hydrates, `subscribeSession(sessionId, sinceCursor)` yields `SessionEvent`s with monotonic `seq` for gap-free resume. An optional `options` bag supports `clientMessageId` for server-echo ID reconciliation and `uiState` for passing a client UI state snapshot to the agent (see [Agent UI Control](#agent-ui-control)). The HTTP implementation maps this contract to the server:

- **HttpTransport** maps the streams to `GET /api/sessions/:id/events` and `GET /api/events` (WebSocket; the same paths also serve SSE for integrations — ADR 260805-041016)

### File Uploads

`uploadFiles` reports progress while sending files to the server:

- **HttpTransport** sends files via XHR (`XMLHttpRequest`) with `FormData` to `POST /api/uploads?cwd=...`. XHR is used instead of `fetch()` because it supports `upload.onprogress` events for real-time progress reporting.

The `UploadFile` interface (`packages/shared/src/transport.ts`) abstracts over the browser `File` API so the shared package stays free of DOM lib dependencies.

Consumers (hooks, components) see the same interface regardless of transport.

## Dependency Injection

Transport is injected via React Context:

```
TransportContext.tsx
  TransportProvider  -- wraps app root, provides a Transport instance
  useTransport()     -- hook to consume the Transport
```

### Standalone Web (`main.tsx`)

```
HttpTransport({ baseUrl: '/api' })
  -> TransportProvider
    -> RouterProvider (TanStack Router)
      -> AppShell (layout route with <Outlet>)
        -> HomeRoomPage (/) or SessionPage (/session)
```

**Client routing**: TanStack Router uses thin file modules in `apps/client/src/routes/`. `router.tsx` configures context, custom search parsing and the generated `routeTree.gen.ts`; the shared `router-plugin.ts` generates and splits routes in both client Vite and desktop renderer builds. A pathless `_shell` renders `AppShell`, with `_home` preserving the shared home tabs. See [Routing](routing.md) for the complete inventory, navigation factories, redirects and search contracts.

Existing-session links carry opaque session identity. Server resolution supplies authoritative runtime and cwd; an agent registration is optional. Explicit drafts preserve optimistic creation and launch choices. Unregistered launch folders use durable caller-scoped `launchRef` references, whose API enforces person and directory boundaries without exposing paths in canonical URLs.

**Home is the #team room.** `/` renders the room every install is opened with (spec `team-room-home` D3.2), through the same `RoomSurface` `/channels?id=` renders — one room widget, two addresses, no fork. `app/HomeRoomPage.tsx` is the composition: it finds the room by the `wellKnown: 'team'` key on `GET /api/rooms` (never by slug, which a person may rename), draws four honest states before there is a room to draw, and mounts the pinned triage header above the room's scroller. It sits at the app layer because it composes two widgets, and a widget may not import another widget.

**The home surface is a layout, not a route.** `/`, `/activity`, `/tasks` and `/workspaces` are one tabbed place, and the tab bar is a second pathless layout route (`_home`, `widgets/home/ui/HomeSurfaceLayout.tsx`) nested inside `_shell`. Because it uses `id` rather than `path` and declares no `validateSearch`, the four pages keep their exact addresses, their own search schemas and their own loaders, so `/activity?categories=agent` still arrives with its filter applied. The active tab is derived from `location.pathname` on every render — there is no tab state to keep in sync with the URL. `shared/config/home-surface.ts` owns the list of those four paths; the tab bar reads it to name the tabs and `features/dashboard-sidebar` reads it to keep the sidebar's single **Home** entry lit across all four.

Each route provides its own sidebar content via a private slot hook in `AppShell` (`useSidebarSlot`); the header is declarative instead. Every route declares its bar as `staticData.header` in its file module — a component, or `null` for layout/root/redirect-only routes that have no bar of their own. `router.tsx` augments TanStack's `StaticDataRouteOption` with a required `header` field, which is what makes `staticData` a required route option on every route: add a route and forget its bar, and the build fails rather than silently inheriting whatever route rendered last (the old `pathname` switch's failure mode — every channel and DM once read "Dashboard", DOR-587, and Workspaces/Connections/Your reports did the same later, DOR-919). `AppShell`'s `useRouteHeader` calls `resolveRouteHeader` (`layers/widgets/one-bar/model/route-header.ts`) on the router's match chain, walking leaf-first and returning the first non-null `header` — so `/`, a leaf under the `_home` layout that declares `null`, still gets its own bar instead of the layout's absence of one. The sidebar body and the resolved header both cross-fade on route change via `AnimatePresence`. `/` renders `DashboardSidebar` + `DashboardHeader`; `/session` keeps the same `DashboardSidebar` roster (the old session drill-in was retired — per-session context now lives in the right-panel inspector) with the `SessionHeader`. A registered `sidebar.body` contribution can take over the body wholesale for its route (the marketplace facet panel does this on `/marketplace`).

The header components live in `apps/client/src/layers/widgets/one-bar/` — a widget rather than a feature, because its route bars compose several features each. `features/top-nav` keeps only `CommandPaletteTrigger`, `SystemHealthDot`, and `useSystemHealth`. `OneBar` lays out `[identity] [chips] [fill] [actions]`; `BarFixedCluster` (`apps/client/src/app/header/BarFixedCluster.tsx`) — search, the inbox bell, the right-panel toggle — lives in the app layer because the bell is a widget and a widget never imports another one. `AppShell` renders it once as a sibling _after_ the cross-fade, so those three controls never re-animate on navigation and no route's bar can render past them.

**The swap region is now exactly the body.** `AppShell.tsx` wraps only `sidebarSlot.body` in the animated swap. The header block above it and `SidebarFooter` (→ `SidebarFooterStrip`) below it are both siblings outside it, so a takeover replaces the roster and leaves the panel's identity and its destinations standing. The navigation used to render inside `DashboardSidebar` — which _is_ the body — so navigating to `/marketplace` destroyed it; it moved out with the sidebar redesign's zone shell, and moved again into the footer strip when the panel went down to one nav implementation (spec `sidebar-now-today-library` BC-47).

**The rule is that only the body swaps.** The header block and the footer strip are both persistent chrome and both belong outside the swap region, so a takeover replaces the middle of the panel and nothing else — the operator never loses the New menu or the destination icons to somebody's extension, and there is always a way back out of a contributed body. It is a review blocker to render either piece inside `sidebarSlot.body`, and `app-shell-slots.test.tsx` asserts both stay mounted across a takeover, with the built-in sections and with a contributed body.

**On a phone the sidebar is not mounted at all.** Below 768px `AppShell` selects `widgets/mobile-tabs`'s `MobileTabsLayout` instead — three destinations along the bottom (Home, DorkBot, You), no drawer and no hamburger (spec `sidebar-now-today-library` §9, P4.1). Home is the sidebar's list with the answer cards for whatever needs you above it. A contributed `sidebar.body` takeover replaces the list there and leaves the answer cards standing, which is the one place mobile deliberately differs from desktop: browsing somebody's extension is not a reason to stop being told something needs you. So a takeover has three shapes to keep working in, not two: desktop with the built-in sections, desktop with a takeover body, and the phone's Home panel.

Search params use `@tanstack/zod-adapter` with `zodValidator()`. Hooks `useSessionId()` and `useDirectoryState()` read/write via `useSearch`/`useNavigate` internally, preserving their public API.

## Transport Implementations

### HttpTransport (`apps/client/src/layers/shared/lib/transport/http-transport.ts`)

Communicates with the Hono server over HTTP, with the durable streams on WebSockets:

- Standard `fetch()` for CRUD operations
- `postMessage` POSTs the trigger and parses the `202 { sessionId }` body
- `subscribeSession`/`subscribeSessionList` consume the durable streams (`GET /sessions/:id/events`, `GET /events`) over WebSocket, validating frames against `@dorkos/shared/session-stream`
- `uploadFiles` uses XHR with `FormData` for progress tracking
- Constructor takes `baseUrl` (defaults to `/api`)

Domain-specific methods (Relay, Tasks, Mesh) are delegated to factory-produced objects to keep concerns separated:

- `createRelayMethods(baseUrl, getClientId)` — Relay bus, adapters, bindings, events
- `createTasksMethods(baseUrl)` — Tasks schedules and runs
- `createMeshMethods(baseUrl)` — Mesh discovery, registry, topology
- `createMarketplaceMethods(baseUrl)` — Marketplace sources, package listing, install/uninstall/update, cache (`apps/client/src/layers/shared/lib/transport/marketplace-methods.ts`)

HttpTransport uses `Object.assign(this, createRelayMethods(...))` at construction time. Each factory lives in its own file under `transport/` and handles HTTP serialization for its domain. This keeps the Transport interface unified while allowing independent testability of domain methods.

### Authentication across the Transport seam

Optional local login (Better Auth) rides the same seam without changing the Transport interface:

- **HttpTransport** sends `credentials: 'include'` on every fetch path (the central `fetchJSON` in `shared/lib/transport/http-client.ts`, plus `ws-connection.ts` and `session-stream-methods.ts`, whose sockets carry the cookie on the handshake). The Better Auth session cookie rides the browser cookie jar, so the constructor needs no token wiring. When a gated request returns `401 { code: 'AUTH_REQUIRED' }`, the client's auth-required signal flips and `AuthGuard` (`features/auth`) renders the `LoginScreen`. Machine callers may instead send `Authorization: Bearer <api-key>`.

Server-side, the single `sessionGate` middleware enforces this for `/api/*` and `/mcp` only when `config.auth.enabled` is true; otherwise it is a zero-overhead pass-through. See `contributing/authentication.md` for the full auth architecture.

## Data Flow

### Standalone Web (HttpTransport)

`POST /api/sessions/:id/messages` is trigger-only AND accept-only (ADR-0264, amended by ADR 260811-184735): it returns `202` immediately, without waiting for the turn ahead of it, and never `409` — a busy session queues the message instead of refusing it. The body carries the canonical session id plus a delivery receipt (`messageId`, `outcome`, `queuePosition`), but the receipt cannot say whether the turn started immediately or is waiting behind another: `queuePosition` reads `1` in both cases. ALL turn delivery — and cross-client sync — rides the durable per-session stream `GET /api/sessions/:id/events` (snapshot → gap-free replay (`?resume=` on WebSocket; `Last-Event-ID` on SSE) → live `SessionEvent`s with monotonic `seq`), owned client-side by `StreamManager` (`shared/lib/transport/stream-manager.ts`); `turn_start` there is the only signal that this message's turn actually began.

Server-side, every caller that can start a turn (HTTP route, MCP tool, relay, CLI) now goes through one ingress, `MessageDispatcher` (`services/session/message-dispatcher.ts`, spec `persistent-session-runtime`): it decides whether a message runs now or waits, and if it waits, in the durable `MessageQueueStore` rather than an in-memory list — so a queued message survives a server restart. A dequeue fires only on `turn_end`, never on a bare `result`, and never while the session has a pending interaction open. Every subscribed client sees the same queue, hydrated on the snapshot's `queuedMessages` and kept live by `queue_update` stream events (see `contributing/data-fetching.md`).

```
User input -> SessionComposer -> ConversationTarget.send() -> useChatSession.submitContent()
  -> transport.postMessage(sessionId, content, cwd) -> POST /api/sessions/:id/messages -> 202
  -> MessageDispatcher: runs now (detached) or joins the queue if a turn is already open
  -> a running turn's StreamEvents feed the per-session projector (monotonic seq)

Delivery (always, for every subscribed client):
  -> GET /api/sessions/:id/events (durable stream: snapshot -> replay -> live)
    -> StreamManager validates SessionEvent frames -> session stream store applies them
      -> React state updates -> UI re-render

Session list (sidebar/liveness):
  -> GET /api/events (global stream) -> session_upserted / session_removed / session_status
```

See [Agent UI Control](#agent-ui-control) for the bidirectional UI-command pattern.

## Shared visual primitives

`packages/ui` owns portable visual and interaction behavior; applications own state, routing, validation, permissions and requests. The client imports through its FSD facade, while Community and site forms import public package exports. The standalone catalog renders these same implementations; application feature simulations stay in the client playground. Native controls, framework-owned documentation UI and deliberate marketing/domain composition remain local. See [shared-ui.md](shared-ui.md) for the consumer inventory, CSS and portal contracts, and release procedure.

## Tabbed Dialog Primitive (`TabbedDialog`)

`apps/client/src/layers/shared/ui/tabbed-dialog.tsx` is the high-level primitive for any sidebar-tabbed dialog in DorkOS. It owns the responsive sidebar, mobile drill-in behavior, animated active-tab pill, deep-link sync via `useDialogTabState`, and extension-slot merging. `SettingsDialog` consumes it as a thin declarative wrapper around a `tabs[]` array.

**Reach for `TabbedDialog` when you need:**

- A sidebar-navigated dialog with multiple tabs
- Deep-link entry points ("open dialog X to tab Y")
- Responsive mobile drill-in behavior

**Reach for `NavigationLayout` directly when you need:**

- A bare layout primitive without a `ResponsiveDialog` wrapper (e.g., embedded in a non-modal page)
- Tab content that needs to live outside the parameterless `component: ComponentType` shape
- Custom dialog chrome that doesn't fit the `TabbedDialog` API

Keyboard navigation inside the dialog is handled by `NavigationLayout`'s built-in `role="tablist"` — `Tab` into the sidebar, then `Up/Down/Home/End` to navigate between tabs. `TabbedDialog` does **not** register numeric modifier shortcuts (`⌘1-⌘9`) — those conflict with Chrome's browser-level tab-switching on macOS.

For the underlying state-sync hook, see `useDialogTabState` in `shared/model/` (documented in `contributing/state-management.md`).

## Dialog deep linking via URL search params

DorkOS dialogs (Settings, Tasks) and the profile panel are URL-addressable via search params on every route. The `dialogSearchSchema` (`shared/model/dialog-search-schema.ts`) is merged into each route's `validateSearch` schema; consumers use the per-dialog hooks in `@/layers/shared/model` (`use-dialog-deep-link.ts`):

- `useSettingsDeepLink()`: Settings dialog with tab + sub-section deep links (`?settings=`, `?settingsSection=`)
- `useTasksDeepLink()`: the parameterless Tasks dialog (`?tasks=open`)
- `useProfileDeepLink()`: a member's profile (`?profile=<roster id>`, with `?profilePage=` and `?profileRow=`)
- `useOpenConnections()`: navigates to the Connections page (optionally `?app=<id>`). It replaced the old `?relay=open` dialog; Connections is a page, not a dialog

The old Agent dialog params (`agent`, `agentPath`, `profileRef`, `hubTab`) are still parsed only so `useLegacyProfileLinkRedirect` (`features/profile`) can rewrite an old bookmark; nothing writes them.

`RegistryDialog` reads BOTH the URL signal and the existing store flag (`storeOpen || urlSignal.isOpen`) so legacy store-based opens continue to work. Closing the dialog clears both signals. Use the URL hooks for any new cross-page open.

The Inbox popover answers `?inbox=` on every route the same way, with one difference: it is one-shot. `useInboxDeepLink()` (`entities/notifications`, mounted in `AppShell`) reads `?inbox=open` or `?inbox=<waiting item id>`, asks the bell to open through `requestInbox`, and removes the param in place, so a reload or Back does not reopen it. An id names an extension decision; the bell focuses that row, or nothing when it is no longer waiting. A request made before the bell mounts (a cold load) stays pending for 30 seconds so the bell still opens for it; one read while first-run onboarding is up is dropped.

## Namespace compounds (`Composer`, `Conversation`)

Two client slices export their public surface as a namespace object — `Composer.Root` /
`Composer.Input` / `Composer.Attachments` (`features/composer`), then `Conversation.Root` /
`Conversation.Timeline` / `Conversation.LiveLane` / `Conversation.Composer` /
`Conversation.Footer` (`features/conversation`, the second compound built this way) — rather
than loose exports. A host writes `<Conversation.Timeline>` beside `<Conversation.Composer>`
and reads the tree it is building; there is one spelling of each part in the codebase, not
several.

`Conversation` is what a session's transcript, a room's channel and a direct message all
compose from — the row family (`Message.*`), the timeline, the reserved live lane and the
composer host. **The rule, stated once so no host has to rediscover it: behaviour branches on
`ConversationCapabilities`, never on `surface`.** `ConversationSurface` (`'session' | 'room' |
'dm'`) exists only to name which presentation this is for a reader and for `Conversation.Root`,
which is the one file in the slice allowed to compare against it —
`features/conversation/__tests__/no-surface-switches.test.ts` scans every other source file in
`ui/`, `lib/` and `model/` for a `surface ===` comparison or switch and fails on a hit. A room
has reactions and no "Run this with…"; a session has the opposite; the component is identical
either way. See `specs/unified-conversation/02-specification.md` for the full design — the
capability tables, the target/attachment ports, and the live lane's priority stack
(`contributing/design-system.md` → Components → Live lane carries the vocabulary itself).

Example URLs:

- `/?settings=tools` — Settings on Home, Tools tab
- `/team?settings=tools&settingsSection=external-mcp` — Settings on the Team page, Tools tab, scrolled to External MCP
- `/?agent=identity&agentPath=/abs/path/to/repo` — Agent dialog → Identity for that project
- `/x/flow?inbox=01J…` — the Inbox over Flow's page, on that decision

## Agent UI Control

Agents can observe and control the DorkOS client UI through a bidirectional pattern:

**Client → Agent** (UI state awareness): The client captures a `UiState` snapshot (canvas, panels, sidebar, active agent) and passes it via `postMessage(id, content, cwd, { uiState })`. The server forwards this to the SDK as context injection, giving the agent situational awareness of what the user sees.

**Agent → Client** (UI commands): The agent calls the `control_ui` MCP tool, which validates a `UiCommand` via `UiCommandSchema` and emits a `ui_command` stream event to the durable stream. The client dispatches this via `executeUiCommand()` (`layers/shared/lib/ui-action-dispatcher.ts`), a pure side-effect dispatcher that mutates the Zustand store.

A companion `get_ui_state` MCP tool lets agents query the current UI state without sending a message.

### UiCommand Actions

| Action                                        | Effect                                                       |
| --------------------------------------------- | ------------------------------------------------------------ |
| `open_canvas`                                 | Opens the canvas panel with URL, markdown, or JSON content   |
| `update_canvas`                               | Updates canvas content without toggling visibility           |
| `close_canvas`                                | Closes the canvas panel                                      |
| `open_panel` / `close_panel` / `toggle_panel` | Controls named panels (settings, pulse, relay, mesh, picker) |
| `open_sidebar` / `close_sidebar`              | Controls sidebar visibility                                  |
| `show_toast`                                  | Shows a toast notification (success, error, info, warning)   |
| `set_theme`                                   | Switches between light and dark theme                        |
| `scroll_to_message`                           | Scrolls chat to a specific message ID                        |
| `switch_agent`                                | Switches to a different agent by working directory           |
| `open_command_palette`                        | Opens the command palette                                    |

### Key Types

- `UiState` — client snapshot (canvas, panels, sidebar, agent) passed to the agent
- `UiCanvasContent` — discriminated union (`url` | `markdown` | `json`) for canvas payloads
- `UiCommand` — discriminated union on `action` (14 variants)
- `UiCommandEvent` — stream event wrapper (`{ type: 'ui_command', command }`)

All types defined in `packages/shared/src/schemas.ts`, re-exported from `packages/shared/src/types.ts`.

### Files

| File                                                               | Purpose                                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `packages/shared/src/schemas.ts`                                   | `UiStateSchema`, `UiCommandSchema`, `UiCommandEventSchema`, `UiCanvasContentSchema`                |
| `apps/server/src/services/session/browser-seat/ui-capabilities.ts` | `ui.control` / `ui.state` capabilities, projected as the `control_ui` and `get_ui_state` MCP tools |
| `apps/client/src/layers/shared/lib/ui-action-dispatcher.ts`        | `executeUiCommand()` — pure dispatcher, no React deps                                              |

## Runtime Registry

DorkOS abstracts agent backends behind the `AgentRuntime` interface (`packages/shared/src/agent-runtime.ts`). Routes and services interact with every backend through this one contract; four production runtimes implement it: **Claude Code** (default), **Codex**, **OpenCode** and **Doe** (DorkOS's own engine from `packages/doe`, shown in the app as "Runs on: DorkOS"), plus the deterministic **test-mode** runtime for e2e. A default-off experiment, `computer-local` (OpenCode inside a Lima VM), lives in `services/computers/` rather than here.

### Adapter Lineup

Each adapter lives in its own directory under `apps/server/src/services/runtimes/`, owning its SDK behind an ESLint boundary:

```
services/runtimes/
├── claude-code/   # @anthropic-ai/claude-agent-sdk — default runtime (JSONL transcripts, MCP tools, plugins)
├── codex/         # one supervised `codex app-server` process per Codex home (ADR 261005-113107)
├── opencode/      # @opencode-ai/sdk — managed `opencode serve` sidecar (ADR-0308)
├── doe/           # @dorkos/doe: DorkOS's own engine, no idle process
└── test-mode/     # scripted scenario runtime for e2e (DORKOS_TEST_RUNTIME)
```

**Codex: one app-server process per home (ADR 261005-113107, which supersedes ADR-0309).** Turns reach Codex through `codex app-server` (JSON-RPC over stdio). `app-server/process-pool.ts` keeps one supervised child per (binary, `CODEX_HOME`, environment fingerprint), in practice the person's Codex home and the credits home: spawned lazily, restarted with backoff, idle-reaped only when nothing (an open turn, a pending request, a background terminal) still holds it. `transport/codex-transport.ts` is the seam between `CodexRuntime` and the process; `app-server/json-rpc-client.ts` speaks the protocol and `app-server/notification-mapper.ts` turns notifications into `StreamEvent`s. One DorkOS session maps to one Codex thread, and the map is durable adapter-owned state (`codex_threads` table via `CodexThreadMap`, first-write-wins). The app-server capabilities (`CODEX_APP_SERVER_CAPABILITIES` in `runtime-constants.ts`) declare real approvals, questions and steer (`supportsToolApproval`, `supportsQuestionPrompt`, `supportsSteer`); secrets never ride argv or the process environment. Sessions DorkOS created read history from its own event log; Codex threads started elsewhere (CLI, desktop) are discovered from Codex's native rollouts by `native-session-reader.ts`, so past sessions survive a restart.

**Doe: DorkOS's own engine.** `services/runtimes/doe/` wraps `@dorkos/doe` (`DOE_CAPABILITIES`, `type: 'doe'`). It keeps no idle process (`supportsPersistentSession: false`): each turn runs a fresh facade against durable model records. It registers when `runtimes.doe.enabled` is on, with no inference configured until a person sets one up.

**OpenCode — the sidecar model (ADR-0308).** One managed `opencode serve` process per DorkOS server (`server-manager.ts`): lazily spawned on first OpenCode use, bound to `127.0.0.1` with per-boot basic-auth credentials, health-checked with an exponential-backoff restart ladder, and torn down (SIGTERM → SIGKILL) in `shutdownServices()`. All I/O rides the SDK — OpenCode's own session store is opaque to DorkOS. A single global SSE subscription (`global-event-hub.ts`) fans events out per session (one subscription per runtime, not per session); `approvals.ts` forwards OpenCode permission requests through the standard tool-approval flow (answered `once`/`reject` only, never `always`, so OpenCode-side rule state cannot diverge from DorkOS). OpenCode is also the open-source-model path: its provider catalog (Ollama, any OpenAI-compatible endpoint) surfaces in the DorkOS model picker as `provider/model` options.

The non-default adapters register in `apps/server/src/startup/runtimes.ts`, gated on `runtimes.codex.enabled` / `runtimes.opencode.enabled` / `runtimes.doe.enabled` config, and probe their external requirements (binary + auth) via `checkDependencies()` — surfaced through `GET /api/system/requirements` and the client's needs-setup flow. Every runtime must pass the shared conformance suite (`runtimeConformance(makeRuntime)` from `@dorkos/test-utils`). The full checklist for adding another runtime is `contributing/adding-a-runtime.md`.

### AgentRuntime Interface

The `AgentRuntime` interface defines all operations that an agent backend must support:

- **Session lifecycle**: `ensureSession`, `hasSession`, `updateSession`
- **Messaging**: `sendMessage` (returns `AsyncGenerator<StreamEvent>`)
- **Interactive flows**: `approveTool`, `submitAnswers`, `interruptQuery`
- **Session queries**: `listSessions`, `getSession`, `getMessageHistory`, `getSessionTasks`, `getSessionETag`, `getLastMessageIds`, `readFromOffset`
- **Hydration & streaming**: `getSessionSnapshot`, `subscribeSession` (resumable, monotonic `seq`), `subscribeSessionList`
- **Session locking**: `acquireLock`, `releaseLock`, `isLocked`, `getLockInfo`
- **Capabilities**: `getSupportedModels`, `getCapabilities` (returns `RuntimeCapabilities`)
- **Dependency checks**: `checkDependencies` (binary/auth probes behind `GET /api/system/requirements` and the client's needs-setup flow)
- **Commands**: `getCommands`
- **Lifecycle**: `checkSessionHealth`, `getInternalSessionId`
- **Optional DI**: `setMcpServerFactory?`, `setMeshCore?`, `setRelay?`, `setSessionSettings?`

### RuntimeCapabilities

Each runtime declares static capability flags via `getCapabilities()`:

| Field                       | Description                                                                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`                      | Runtime type identifier (`claude-code`, `codex`, `opencode`, `doe`, `test-mode`)                                                                                                         |
| `supportsToolApproval`      | Whether tool approval UI should be shown                                                                                                                                                 |
| `supportsCostTracking`      | Whether dollar-cost tracking is available (gates the cost strip)                                                                                                                         |
| `supportsResume`            | Whether sessions can be resumed                                                                                                                                                          |
| `supportsMcp`               | Whether DorkOS can inject its MCP tool server                                                                                                                                            |
| `supportsManagedMcpServers` | Whether DorkOS can inject an agent's own managed MCP servers — the "Add server" affordance on an agent profile's MCP servers page — distinct from `supportsMcp`'s in-process tool server |
| `supportsQuestionPrompt`    | Whether the AskUserQuestion interactive flow is supported                                                                                                                                |
| `supportsPlugins`           | Whether marketplace plugins / plugin commands apply                                                                                                                                      |
| `permissionModes`           | Structured mode declaration: `{ supported, default, values[] }` — the picker renders exactly this set                                                                                    |
| `nativeContext`             | Context kinds the runtime injects natively (ADR-0273)                                                                                                                                    |
| `features`                  | Open extension map for runtime-specific flags (ADR-0256)                                                                                                                                 |

Capability-gated UI renders only what the active runtime declares — e.g. the cost strip is absent on Codex (`supportsCostTracking: false`, token usage only), and the permission picker shows Codex's own modes rather than Claude's.

### RuntimeRegistry

`RuntimeRegistry` (`apps/server/src/services/core/runtime-registry.ts`) is a singleton that holds all registered runtime implementations.

Key methods:

- `register(runtime)` — register or replace a runtime by its `type` string
- `getDefault()` / `getDefaultType()` / `setDefault(type)` — the default runtime (claude-code unless changed). Shape-neutral: callers use only the `AgentRuntime` interface, so any registered runtime is a valid default. The relay's Claude Code adapter, which genuinely needs Claude-specific methods, binds the concrete claude-code runtime at the composition root instead (`relayAgentRuntime` from `startup/runtimes.ts`, passed as an `agentRuntimes` map keyed by the runtime's own `type`). The relay's binding subsystem prefers `getDefaultType()` when choosing where to create chat-originated sessions, but falls back — with a log — to the runtime the relay actually holds rather than disabling routing
- `resolveForSession(sessionId)` — per-session dispatch: reads the session's immutable runtime binding from `session_metadata` (ADR-0255)
- `persistSessionRuntime(sessionId, type, origin, agentPath?)` — records the binding when the session starts, **first-write-wins** (a session's runtime never changes after that). A row created earlier by a settings change carries no runtime, and this call claims it; a row that already names one is left alone. `origin` is a required, exhaustive `TurnOrigin` union (declared in `packages/shared/src/turn-port.ts` and re-exported from `services/session/origin/turn-origin.ts`, DOR-2105) naming what started the session — `interactive`, `room`, `schedule`, `relay-binding`, `agent-dm`, `connector-event`, `test-harness`. It is the only input to how much power the new row is seeded with, through the single `permissionSeedForOrigin` mapping, which answers `configured-stop` (seed on insert and on a claim — `interactive`), `configured-stop-on-insert` (seed only a row this write mints — a `room` nobody bridged) or `none` (everything else). A new turn-starting surface cannot compile until that switch handles it; the policies and the reason they differ are ADR `260919-010733`
- `resolveForAgent(agentId, meshCore?)` — looks up the agent's manifest to determine which runtime to use, falling back to the default
- `listRuntimes()` — all registered runtimes (powers session-list aggregation)
- `getAllCapabilities()` — returns capability flags for all registered runtimes (used by `GET /api/capabilities`)

### How Routes Use the Registry

Routes never reference a specific runtime class, and lint refuses a route that imports a concrete adapter (`apps/server/eslint-rules/routes-imports.js`, DOR-4923). The route files that still do are listed there until DOR-5152 changes how routes reach a runtime; the list only shrinks. Session-scoped routes resolve the session's own runtime; the session list aggregates across all of them:

```typescript
import { runtimeRegistry } from '../services/core/runtime-registry.js';

// Per-session routes dispatch on the session's persisted runtime (ADR-0255)
const runtime = await runtimeRegistry.resolveForSession(sessionId);

// Listing aggregates every registered runtime (ADR-0310)
const { sessions, warnings } = await aggregateSessionList({
  runtimes: runtimeRegistry.listRuntimes(),
  projectDir,
});
```

For a **new** session, `resolveRuntimeTypeForNewSession` (`services/session/launch/launch-session.ts`) picks the type — explicit `body.runtime` hint (or `?runtime=` launch param) > agent manifest `runtime` field > registry default — and `persistSessionRuntime` freezes it there, on the first message.

A session that has not sent one yet has **no** runtime, and `session_metadata.runtime` is NULL to say so. Changing a setting before the first message (the pre-launch picker) creates the row, and that write deliberately names no runtime and seeds no defaults: it does not know which runtime the session will run on, and every default is a per-runtime answer. Reads resolve an unbound row exactly like a row-less one — by inference, never persisted — so nothing is blocked in the meantime (DOR-812).

### Capacity limits (ADR 261223-012246)

There are two capacity limits, and both wait. "Agent chats at once" (`runtimes.maxAgentChats`) guards work: admission (`services/runs/admission.ts`) holds a run nobody typed into as `machine_full` until another lets go. The warm-process ceiling (`runtimes.claudeCode.maxWarmProcesses`, sized to memory when unset) guards memory: a launch past it waits for a free process in `session-pump-registry.ts`. A message a person typed, or one chat sent another, waits before its turn is built (`message-dispatcher/slot-hold.ts` asks the runtime's optional `claimTurnSlot`): it keeps its queue row, survives a restart, is checked afresh once a process is free, and after `SESSIONS.MESSAGE_SLOT_WAIT_MS` is given up, with its sender told once. Every other turn waits before it starts, for up to `SESSIONS.WARM_SLOT_WAIT_MS`. A turn with Warm agents off starts its own program and waits on the same ceiling (`slot-wait/cold-turn-slots.ts`); room turns pass only this limit, since admission never counts them toward agent chats. Session records are bookkeeping, not a limit. Past `SESSIONS.RECORDS_PER_WARM_PROCESS` times the warm ceiling, idle records are cleared least recently used first; a busy record is never cleared or refused, and busy records past that line are logged and reported as a likely leak. A new limit guards a real resource, waits when full, takes its number from the machine or a setting, names that setting in its message, and shows in Control Center. `services/runtimes/__tests__/capacity-refusal-census.test.ts` fails if an adapter refuses a turn for being full.

### Aggregated Session Listing (ADR-0310)

Session history is **runtime-specific**: Claude Code reads JSONL transcripts, OpenCode reads its sidecar store, Codex reads a DorkOS-owned event log for sessions created here and Codex's native rollouts for threads started elsewhere (with `codex_threads` keeping bindings and metadata), and Doe reads its own log-backed history. There is no universal transcript store. `GET /api/sessions` and the global session-list stream aggregate instead:

- `aggregateSessionList` (`services/session/catalog/aggregate-session-list.ts`) fans out `listSessions` across `listRuntimes()` with `Promise.allSettled` and a per-runtime time budget, merges and sorts by `updatedAt`, and tags every session with its `runtime` type. A failing or slow runtime degrades to partial results plus a `warnings[]` entry in the response envelope — never a failed request. An optional `?runtime=` query filters to one runtime.
- `session-list-broadcaster` (`services/session/catalog/session-list-broadcaster.ts`) fans in `subscribeSessionList` across all registered runtimes with per-runtime failure isolation, feeding the global `GET /api/events` stream. Runtimes must register **before** the broadcaster starts (see the ordering in `startup/runtimes.ts`).

### Per-Session Settings Persistence (ADR-0260 / ADR-0261)

Per-session settings — `permissionMode`, `model`, `effort`, `fastMode` — are **owned by the API core layer**, not by any runtime. They are persisted in the `session_metadata` table (the same table that holds immutable runtime ownership; settings columns use last-write-wins, identity columns first-write-wins). Runtimes stay pure executors.

**The seam mirrors `AgentRegistryPort`/`RelayPort`:** the core exposes a narrow `SessionSettingsPort` (`getSessionSettings`/`saveSessionSettings`/`rekeySessionSettings`, implemented by `RuntimeRegistry`) and injects it into a runtime via the optional `setSessionSettings?(port)` setter where it is registered (`apps/server/src/startup/runtimes.ts`). A new runtime gains durable settings by accepting that one port — no DB code of its own.

**Source-of-truth model:**

- **Persisted store = truth.** It survives idle eviction (30-min `checkSessionHealth`) and server restart.
- **In-memory session = warm cache.** Needed for the live `query.setPermissionMode` and per-turn reads.
- **SDK transcript = legacy fallback only** (sessions created before this feature).

**Flow (claude-code):**

- **Hydrate** in `ensureForMessage` — the funnel every send path shares (HTTP, Tasks, relay). When the in-memory session is absent, seed from the port. Precedence: `per-send override → persisted → runtime default` (the runtime declares its default via `RuntimeCapabilities.permissionModes.default`).
- **Write-through** in `updateSession` — persist the operator's change first (durable even if the live apply fails), then best-effort `setPermissionMode`. Only user-driven PATCHes reach `updateSession`, so transient per-send overrides are never persisted.
- **Display overlay** in `services/session/resolution/session-settings-overlay.ts` — the one projection of the store onto a `Session` for display, shared by every path that hands a session to a client: `GET /`, `GET /:id`, `GET /recent`, and the `session_upserted` fan-out in `SessionListBroadcaster`. Keeping them on one helper is what makes the session-list badge, the in-session toolbar, and runtime enforcement read one value; four separate derivations is exactly how they came to disagree (DOR-463).
- **One key.** The overlay resolves each session's store key through `getInternalSessionId(id) ?? id` — the same translation `PATCH /:id` uses to WRITE — and reads that key and no other. A read that keys by the raw id alone misses the row the operator just wrote; a read that tries several keys makes the answer depend on which id the caller asked by.
- **Re-key on rebind.** The adapter moves the row the moment it binds a new canonical id (`SessionStore.rebindSdkSession` → `rekeySessionSettings`, DOR-493), so the operator's choice follows the session instead of being stranded under the id it was written for. Without the move, a turn sent under the canonical id after eviction or a restart hydrates a miss and the runtime ENFORCES its default mode instead of the operator's. Claude-code is the only runtime that aliases at all; the others return `undefined` from `getInternalSessionId` and never re-key. The property to keep is **an operator's explicit choice never loses to anything that is not a newer operator's explicit choice** — and the merge cannot keep it alone, because the rows record no provenance: an operator's `plan` and a server-seeded `acceptEdits` are the same shape once written. Both merge directions were measured wrong on some input (source-wins loses a newer operator choice; destination-wins loses a real one to a seeded default, since `persistSessionRuntime` INSERTs rows pre-filled from `runtimes.defaultTrustStop`). What keeps it is **ordering**: the row moves before the event that lets `trigger-turn` announce the canonical id, and nobody can name an id they have not been told — so by the time a POST can arrive under the new id, the row is there and bound, nothing is seeded, and nothing is counted as a second session. Destination-wins per field is what remains, correct for the one input still reachable: two rows that both hold operator choices. The move is also **best-effort at the seam**: a settings-store failure warns and leaves the row where it was rather than failing the turn, while the id alias is published either way (approvals, interrupt and the event stream all resolve through it). Note what this does not buy — a session can still end up with two rows if a stale client POSTs under the retired id, because `persistSessionRuntime` mints one for whatever id it is handed (DOR-837). The re-key moves the row; it does not reserve the id it vacated.
- **Retired ids never reach a list.** `aggregateSessionList` drops any session whose runtime aliases it onto a different canonical id, because every single-session route resolves that id to the successor. The invariant it buys: every id in a listing resolves to itself.

Every claude-code query is launched with `allowDangerouslySkipPermissions: true` (ADR-0261) — a pure capability gate the SDK consults only in `bypassPermissions` mode (verified inert in other modes), so the operator can switch a live session to bypass instantly instead of the SDK rejecting the escalation.

### File Organization

Each adapter is self-contained in its directory (see [Adapter Lineup](#adapter-lineup) above for `codex/`, `opencode/` and `doe/`). All Claude Code-specific services live under `services/runtimes/claude-code/`:

| File                                 | Purpose                                                                           |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| `claude-code-runtime.ts`             | `ClaudeCodeRuntime` class implementing `AgentRuntime` (composition root)          |
| `agent-types.ts`                     | `AgentSession` and `ToolState` interfaces (shared across subdirs)                 |
| `runtime-constants.ts`               | Shared constants used across ClaudeCodeRuntime modules                            |
| `index.ts`                           | Barrel export for `ClaudeCodeRuntime`                                             |
| `messaging/message-sender.ts`        | Extracted send-message logic (streaming, tool-group resolution, context building) |
| `messaging/context-builder.ts`       | Runtime context injection for system prompt                                       |
| `messaging/interactive-handlers.ts`  | Tool approval, question flows, and MCP elicitation                                |
| `messaging/interaction-wait.ts`      | A prompt's two-stage wait: park at the countdown, refuse at the ceiling           |
| `messaging/permission-mode-guard.ts` | Resolves the effective permission mode (incl. auto-mode fallback)                 |
| `messaging/runtime-cache.ts`         | `RuntimeCache` — caches models, subagents, and other slow-fetch runtime data      |
| `sdk/sdk-event-mapper.ts`            | Thin dispatcher: SDK message to `StreamEvent` (routes to `event-mappers/`)        |
| `sdk/event-mappers/`                 | Per-category mappers (system / stream / message / result)                         |
| `sdk/sdk-error-mapping.ts`           | SDK error/refusal subtype to `ErrorCategory` surfacing                            |
| `sdk/sdk-utils.ts`                   | `makeUserPrompt()`, `resolveClaudeCliPath()`                                      |
| `sdk/build-task-event.ts`            | Task event builder                                                                |
| `sessions/transcript-reader.ts`      | JSONL session data reader                                                         |
| `sessions/transcript-parser.ts`      | JSONL line parser                                                                 |
| `sessions/task-reader.ts`            | Task state parser                                                                 |
| `sessions/session-store.ts`          | `SessionStore` — in-memory store for active `AgentSession` objects                |
| `sessions/session-list-watcher.ts`   | Fleet-wide session-list watcher backing `subscribeSessionList` (file watching)    |
| `sessions/question-answers.ts`       | Structured-question answer mapping                                                |
| `tooling/command-registry.ts`        | Slash command discovery                                                           |
| `mcp-tools/`                         | MCP tool server (core, tasks, relay, mesh, adapter, binding, UI, extension tools) |

Every runtime SDK is contained exclusively within its adapter directory, enforced by `no-restricted-imports` rules in the server's `eslint.config.js` (shared ban constants):

| SDK                              | Confined to                      |
| -------------------------------- | -------------------------------- |
| `@anthropic-ai/claude-agent-sdk` | `services/runtimes/claude-code/` |
| `@openai/codex-sdk`              | `services/runtimes/codex/`       |
| `@opencode-ai/sdk`               | `services/runtimes/opencode/`    |

No other server code imports a runtime SDK directly.

### Subagent Text Streaming

When the main agent spawns a subagent via the `Task` tool, the subagent's output is streamed live into that task's inline block. Two non-obvious facts make this work:

- **The SDK forwards whole messages, not deltas.** With `forwardSubagentText` (SDK 0.3.168+), a subagent's output arrives as complete `assistant` messages tagged with `parent_tool_use_id` — _not_ as token-level stream deltas. `sdk/event-mappers/message-event-mapper.ts` detects the tag, extracts each text block, and emits a `subagent_text_delta` stream event carrying `{ parentToolUseId, text }`. Non-text blocks (tool_use / thinking) are dropped — v1 is text only.
- **The client side is not wired today.** The client handler that appended each delta to the spawning `Task` part's `subagentText` (`handleSubagentTextDelta`) was retired with the client stream model in spec 255. `SubagentBlock.tsx` still renders a part's `subagentText`, and `subagentText` is still in the part schema (`packages/shared/src/schemas.ts`), but no current code sets it. Check this before you describe live subagent text as working.

### Extension MCP Tools

The external MCP server registers 6 extension management tools:

| Tool                   | Description                                       |
| ---------------------- | ------------------------------------------------- |
| `list_extensions`      | List all extensions with status and scope         |
| `create_extension`     | Scaffold a new extension with template code       |
| `reload_extensions`    | Recompile and reload (all or single)              |
| `get_extension_errors` | Get extensions in an error state with diagnostics |
| `get_extension_api`    | Get full ExtensionAPI type reference              |
| `test_extension`       | Headless smoke test (compile + mock activate)     |

Tools are implemented in `apps/server/src/services/runtimes/claude-code/mcp-tools/extension-tools.ts` and registered in `mcp-server.ts`. All handlers guard on `deps.extensionManager` — when extensions are disabled, tools return descriptive errors.

The agent iteration loop: `create_extension` -> `test_extension` (smoke) -> `reload_extensions` (visual) -> iterate.

## The canvas

`CanvasService` (`apps/server/src/services/canvas/`) owns the `canvas_documents` table and everything that is about the TABLE: dedupe by source key, the twelve-document LRU, the edit lock, `rev` ordering, and publishing. It is **its own service domain** because it serves two owners — a room's shared table under a `room:<id>` scope, and one person's session canvas under `session:<id>` — and a canvas that serves both is a rooms concern in neither direction. Leaving it under `services/rooms/` would have `services/session/` importing from `services/rooms/` to answer a question with nothing to do with rooms.

`RoomCanvasService` (`apps/server/src/services/rooms/canvas/`) is the room FLAVOUR over it: membership, the archived-room refusal, the six-verb allow-list and the ledger. It still hangs off the room service (`getRoomService().canvas`) because the one line a turn writes about it is a room entry, and that class owns the single write path into a room's log.

A session's canvas is the same table under a `session:` scope (spec `canvas-agent-seat`), and the differences are decisions rather than omissions: no ledger (a session's history is its transcript, which already records every `control_ui` call). A session's changes travel as a `canvas` SESSION event — seq'd, ingested through the projector every runtime feeds, and replayed from the ring, so unlike a room's frame it needs no whole-set resync. `HTTP /api/sessions/:id/canvas` is the person's door onto it and refuses any agent `PEOPLE_ONLY`; `control_ui` and `ui.read_canvas_document` are the agent's, and neither takes a session id it could point somewhere else.

**`apply` is the single writer and the single enforcement point**, and it is synchronous. Everything that can say no lives in it: an archived room, an action that is not one of the six canvas verbs, a verb with nothing to act on, and another member's live edit lock. Synchronous, because the claude-code `control_ui` handler answers the model on the same call stack — a refusal enforced later would be refusing something the tool had already called a success. There is no per-turn count (ADR 261006-225605 retired `rooms.maxCanvasOpsPerTurn`).

**Two callers reach it, and a stamp keeps them from doubling** (ADR `260911-200303`). The claude-code handler calls it itself and stamps the `ui_command` event it then pushes; the room turn's collector (`collectReply` in `rooms/turn-door/turn-reply.ts`, which reads the run's turn through the turn port) calls it for every `ui_command` carrying NO stamp, which is how codex and the scripted test-mode runtime reach the same writer. The stamp survives `session-event-normalizer.ts`, which rebuilds that event field by field — without that one edit every claude-code operation applies twice. Where a room turn is happening travels as `MessageOpts.roomTurn`, routing metadata rather than prompt context, and claude-code assigns it unconditionally so a session that ran a room turn writes to no room on its next direct turn.

**A change wakes nobody** (ADR `260911-200302`). Three channels and no fourth: a `canvas` section in every turn's room context, one coalesced entry per turn composed from the service's own per-turn ledger, and an ordinary `@mention` when an agent wants eyes. The `canvas` stream frame is modelled on `reaction` rather than on `entry` — whole-document state, no `seq`, re-sent in full on a resume — so the room stream keeps exactly one cursor. `apply` appends every operation it applies to a per-`turnId` ledger whichever caller called it, and `finishTurn(turnId)` — called once from the collector's `finally`, so a turn the deadline killed still reports what it put up — composes that one line, posts it and clears the ledger. Composing from what the tap happened to observe instead would make "has a row" and "is named in the entry" two different sets.

**Reading it is a room capability, not a claude-code tool.** `read_canvas` is registered in `services/rooms/room-capabilities.ts` as `rooms.read_canvas` on both MCP servers, so claude-code, codex and opencode reach it identically, membership-gated by `callerAuthor` like every other room verb. A document whose tree the READER could not already read comes back as metadata plus one sentence, checked at read time against the row's stored `resolvedCwd` — which is what makes §8.1's property ("a canvas document never lets a member read a tree it could not already read") hold for a member who joined after the document was opened.

**On the client, the room's table is stream-hydrated state, never a query cache and never `localStorage`.** `app-store-room-canvas.ts` holds it keyed by room, filled from `snapshot.canvas` on a cold connect and kept current by the `'canvas'` branch in `use-room-stream.ts`; a resync replaces the whole set rather than merging, which is how a close missed while disconnected self-corrects. The Canvas and Browser right-panel contributions (`app/init-extensions.ts`) gain `routeShowsRoom` and render `RoomCanvasBody` there instead of the session slice; `canvasViewForContent` (`@dorkos/shared/canvas-view`) is the single definition of which view a document belongs to, derived from the viewer dispatch so the tab split cannot drift from it. Every write from the client is a request to `routes/room-canvas.ts`, never a local mutation — which is what keeps what one viewer sees identical to what everyone else sees.

## Community Registry (the fourth seam)

`CommunityAdapter` (`packages/shared/src/community-adapter.ts`) is the fourth swappable seam beside `AgentRuntime`, `Transport` and `ConnectorProvider`. It lets one local server read and write rooms in more than one place — this machine's SQLite rooms, a foreign relay, a hosted community — while keeping each community authoritative for its own rooms. It is the app's way into any space, local or remote (ADR `261122-173853`): the space store's model in `services/spaces` is the one model for a space, this machine's rooms stay the private space's store, held equal to the space store by one contract and one conformance suite per kind of space data (the 2026-12-02 amendment; order in `contributing/architecture-target.md`), and only execution state (workspaces, runtime transcripts and sign-ins, processes) stays on the computer for good. The seam remains server-side for Community credentials. `HttpTransport` exposes qualified Community operations and a remote-room SSE subscription through the local server, while local and remote rooms keep their intentionally separate address and rendering paths.

One instance serves one community, so every address on the port is the pair `(community, roomId)`. `CommunityRegistry` (`apps/server/src/services/communities/registry.ts`) dispatches on the community and holds the human-readable label; `aggregateCommunityRooms` lists across communities with per-community degradation and `warnings[]` — ADR-0310's shape with the nouns changed. Backend differences are **declared capabilities with branched conformance assertions**, never softened shared ones, and `communityConformance` in `@dorkos/test-utils` is the gate. The first backend behind it is this machine's own rooms: `LocalCommunityAdapter` (`apps/server/src/services/communities/local/`) wraps the shipped `RoomService` rather than replacing it, and is registered as `LOCAL_COMMUNITY` at startup so the registry always holds the one community that certainly exists. Author guide: [adding-a-community-adapter.md](adding-a-community-adapter.md).

**Actual wiring:** `GET /api/rooms` lists local rooms through caller-aware `RoomService` operations, not through the single-identity local port. Qualified routes and the subscription runtime lazily obtain owner-qualified remote Community implementations; qualified `/api/communities/:ref/rooms/:roomId` routes and the remote-room SSE stream serve the local app's authorized Community channels. The Buzz implementation is not exported or registered at startup. The independent `apps/space` service retains browser chat, invitations, files, exports, pairing, and its own authority. See [Community development](community-server.md).

## Memory Provider (the fifth seam)

`MemoryProvider` (`packages/shared/src/memory-provider.ts`) is the fifth swappable seam beside `AgentRuntime`, `Transport`, `ConnectorProvider` and `CommunityAdapter`. It is what an agent durably knows: the builtin `MEMORY.md` file today, a vector store or a hosted memory service later, with nothing at a call site learning which. Built by the same four-rule recipe as `CommunityAdapter` — one instance serves one backend, every method is REQUIRED (a capability-gated method whose capability is off rejects with `MemoryUnsupportedError` rather than no-opping), no credential crosses the port, and nothing here executes an agent.

**Scope is the agent identity, never a session or a room.** Every address is `AgentMemoryRef = { agentId, agentPath }`, which carries no session id and no room id, so a provider cannot accidentally shard memory per conversation. That is the feature: an agent in three channels, two DMs and one direct chat is six runtime transcripts and one memory.

`apps/server/src/services/memory/registry.ts` is the dispatcher, and it carries the one behaviour this seam has that the other four do not: **quarantine-and-fallback**. The `memory.provider` config key (default `builtin`) chooses; a provider that FAULTS — throws anything that is not one of the port's own refusals — is benched for the rest of the process, `builtin` takes over the call that faulted and every call after it, and exactly one warning is logged. One, not one per turn. `builtin` itself is never benched, because there is nothing behind it: when the fallback fails, memory degrades to nothing injected and the turn still runs. **Memory must never be able to take down a turn**, and every branch in that module exists to keep that true. Refusals (an ambiguous edit, a write past the cap, "this backend cannot search") are the backend working correctly and bench nobody.

`memoryConformance` in `@dorkos/test-utils` is the gate, with `FakeMemoryProvider` as the second implementation that proves the suite tests the contract rather than the engine. Author guide: [adding-a-memory-provider.md](adding-a-memory-provider.md).

## Projects

**A project is a git main checkout.** A linked worktree (including one under `~/.dork/workspaces/`) and any subfolder belong to their main checkout; a folder in no repository belongs to no project. There is exactly one rule for finding it: `resolveProjectRoot` in `apps/server/src/services/core/project-root/resolve-project-root.ts` runs `git rev-parse --path-format=absolute --git-common-dir` and takes the common dir's parent (or the common dir itself for a bare repository), canonicalized, cached per folder for the process (a "no project" answer for 60 seconds, doubling after each further miss up to 10 minutes), with at most four cached lookups running `git` at once. No other server file may run that git call; `services/projects/__tests__/single-root-rule.test.ts` enforces it, with the rooms domain's ceiling-bounded repository lookup as the one carve-out. The flow run link and the workspace scan both call this module.

`ProjectRegistry` (`project-registry.ts`) remembers every project the server has seen, in the `known_projects` table: the folders live sessions run in (fed from the session-state projector), every agent's folder, every workspace source, and every project a package was installed into. Each project gets one short name that is safe in a URL and never changes once given (for as long as the registry keeps the root; only a lookup-only root can be forgotten, see below): the folder's name, or `name~parent` when another project already had it. `GET /api/projects` lists the ones core has seen; an extension's `ctx.projects` sees only the projects that hold a copy of it or that it reported. A root known only because an extension or a one-off lookup named it is second-class: it never widens where core looks for extension code, stays out of the person's list until it is seen, and counts against the naming extension's cap of 200. `GET /api/projects/lookup` runs the person bar, and the registry keeps at most 200 roots only a person's lookup named, forgetting the least recently used (never a seen root, one an extension named, or one an account rule names), and a forgotten root looked up again may get a different name. `GET /api/runtimes/claude-code/account-eligibility` reads a folder's project without recording it. Anything named from outside core is boundary-checked on the folder and again on the root git answers with. The registry's store is attached right after the database opens, before extensions start, so no name is handed out before the saved names load. Live events that name a folder (an Ask, a capability approval) stamp its `project` with a cache peek, never a git call; list routes resolve first. Spec: `specs/flow-multiproject/02-specification.md` §6.1-6.2.

## Read State (ADR 260808-140956)

**`read_cursors` is the single user-side read-state store.** One table in `@dorkos/db` (`packages/db/src/schema/read-cursors.ts`) answers "how far has this person read" for every kind of thread: `(user_id, thread_kind, thread_id) → last_read_seq, updated_at`, with `thread_kind` constrained to `room | session | inbox`. `last_read_seq` is a position, not a time, so both sides compare integers on a key. `thread_id` is opaque and carries no foreign key: the three kinds live in three stores, one of them (sessions) not in this database at all because session storage is runtime-owned (ADR-0310), and a cursor stays meaningful for a thread that has been deleted.

`user_id` is an `authors.id` (what `resolveCaller(req, res).id` returns, the same namespace as `room_members.author_id`) and **never the Better Auth `user.id`**. The two are indistinguishable strings for the same human, so the mistake lands silently: the person gets a second row per thread and their divider resets the moment login is toggled.

### Two cursors, two questions

| Column                       | Whose        | Answers                                 | Written by                                                                       |
| ---------------------------- | ------------ | --------------------------------------- | -------------------------------------------------------------------------------- |
| `read_cursors.last_read_seq` | a **person** | which entries this human has looked at  | that person's client, through the HTTP route below                               |
| `room_members.last_read_seq` | an **agent** | which entries have been **shown** to it | the ambient participation loop (`services/rooms/room-trigger.ts`), never a route |

The membership column survives Phase 3 unchanged as the RP3 delivery cursor (room-participation spec §8.3): it advances as entries are handed to an agent and is rewound when a claimed turn refuses. The two read the same-looking integer and are never substituted for each other, and no migration collapses them.

### One write path

`PUT /api/read-cursors/:kind/:id` (`read-cursors.advance` on the capability mount, `apps/server/src/services/identity/doors/read-state-capability.ts`), plus `GET` of the same address (`apps/server/src/routes/read-cursors.ts`), is the only way a cursor moves. Its own router rather than more surface on `rooms.ts`, because two of the three kinds are not rooms.

- **People only, in two answers.** A caller whose `X-DorkOS-Agent` token this machine cannot verify never reaches the route: `resolveCaller` refuses it with `401 AGENT_IDENTITY_UNVERIFIED` (DOR-1361), because a revoked agent used to fall through to "no agent presented" and act as the person. A revoked or expired token never gets that far either: since the PUT moved onto the capability mount (DOR-4978), the mount's gate refuses it first with `403 forbidden`. Past that, the check is on the resolved caller's `kind` rather than on the header, so a fourth `resolveCaller` branch keeps the boundary rather than quietly widening it. An agent that IS named gets `403 PEOPLE_ONLY`.
- **The cursor written is always the caller's.** No request names a user, so no client can move (and therefore read back) anyone else's read state.
- **`kind: 'room'` delegates into `RoomService.setReadCursor`**, so a room cursor gets the room's `requireVisibleRoom` check, the monotonic guard, and the recomputed unread count in one call. Writing it straight to the table would emit an event the room list has nothing to patch with, leaving the badge lit on the second device.
- Monotonicity is a write-path invariant, deliberately not a `CHECK`: SQLite cannot express a constraint about a value's own previous state. `ReadCursorStore.set` and `RoomStore.setReadCursor` share the same `lt()` predicate.

`ReadCursorService.advance` broadcasts `read_cursor` on the global `GET /api/events` fan-out **only when the cursor actually moved**, carrying the unread count where one can be computed. A no-op write (opening an already-read thread, the common case) says nothing. The broadcast always names an audience (`readCursorAudience` in `services/rooms/service/room-audience.ts`, required by the service's constructor and by `eventFanOut` itself): every cursor belongs to one person (`userId`) and reaches only that person's own streams. A room cursor must also pass the room's membership check (`roomAudience`), so a person who left the room hears nothing more from it. No agent stream receives one, and a resolver that throws sends the frame to nobody. An agent's cursor is never announced: RP3 advances it once per agent per turn, which would make it the loudest event on the stream, and nothing in the app draws it.

### Client

Rooms and chats share one placement rule (`unreadPlacement` in `apps/client/src/layers/shared/lib/group-timeline.ts`) and one `UnreadDivider` (`apps/client/src/layers/features/conversation/ui/rows/UnreadDivider.tsx`), drawn by the one list both surfaces mount (`Conversation.Timeline`). Chat sessions moved off the per-browser `dorkos:chat:last-seen:*` watermark onto the table, keyed by **transcript position** (server-confirmed message count), not by SSE `seq`. `purgeLegacyWatermarks` in `use-unread-cursor.ts` sweeps the retired prefix on every session open and deliberately does **not** carry the value over: a number one browser wrote about itself, republished as this person's position everywhere, is how one stale tab un-reads a conversation on every device.

### Anti-Patterns

```ts
// ❌ Reading the membership column to answer a person's question
const seq = store.getMember(roomId, personId)?.lastReadSeq; // that is the AGENT delivery cursor

// ✅ Ask the user-side store
const cursor = getReadCursorService().get(callerId, 'room', roomId);

// ❌ Writing a room cursor straight to the table
getReadCursorService().advance(userId, 'room', roomId, seq); // skips visibility + unread count

// ❌ Keying on the Better Auth account id
store.set(session.user.id, 'room', roomId, seq); // silently splits one person into two rows

// ✅ Key on the resolved author id
store.set(resolveCaller(req, res).id, 'room', roomId, seq);
```

There is no `PUT /api/rooms/:id/read-cursor`. It was removed once every client wrote through the generic route; a test in `rooms.test.ts` keeps it gone.

## Capability Registry: a frozen core and a live extension layer

The capability registry (`apps/server/src/services/core/capabilities/registry.ts`) is the one list every agent surface projects its tools from: the in-session MCP server, the external `/mcp` server, the Codex and OpenCode tool lists, `GET /api/capabilities`, `dorkos call` and the permissions pages. It has two layers, and they never mix.

- **The core is composed once and frozen.** `composeRegistry` assembles every DorkOS domain's capabilities at boot, checks their claim tables (ids, MCP names, CLI verbs, HTTP routes) for collisions, and freezes the list. Nothing adds a core capability after boot, and no core domain may use the reserved `ext_` prefix.
- **Extensions add a live layer on top (DOR-2685).** A running extension's tools reach the registry through `contribute`, never as raw definitions: `extension-contribution.ts` builds each definition field by field from what an author may decide, under the extension's own `ext_<id>` namespace, with `source` naming the extension and the area fixed to **Extension tools**. One extension's tools are checked against the same claim tables and join all together or not at all, and they leave (idempotently) before the extension's own cleanup runs when it stops, reloads, is turned off or is removed. A call to a tool whose extension has stopped gets a plain "not available" tool error.
- **Everything downstream follows the live list.** The catalog cache and its `catalogVersion` are rebuilt from core plus the current contributions, and `onChange` reports a monotonic surface version that the server broadcasts as `capabilities_changed` on `/api/events`, so the permissions pages re-read and an open Claude Code chat compares its tool list before its next message. The tier and permission gate is the same for both layers: an extension tool is gated exactly like a core one, and a destructive extension tool asks on every call.

Author guide: `contributing/extension-authoring.md` (`ctx.tools`). Spec: `specs/extension-agent-tools-and-skills/`.

## Extension server halves: inside DorkOS or in their own process

An extension's `server.ts` runs one of two ways, chosen by `serverCapabilities.runtime` after the approval gate and the compile (`services/extensions/extension-server-lifecycle.ts`):

- **In-process (the default, ADR 0213).** `require()`d into the server process with its full access. Most extensions, every core extension.
- **Separately (`runtime: "subprocess"`, DOR-2686).** `services/extensions/isolation/` forks it as its own Node process with Node's permission model on and fixed grants (read its staged run folder, write its files folder), a scrubbed environment and a heap cap. The child reports what the permission model allows before any extension code runs, and the host refuses to go on unless every limit is confirmed: there is no fallback to running in-process. The host builds the extension's **real** `ctx` with `createDataProviderContext`, exactly as in-process, and `ctx-dispatcher.ts` routes each call from the child's proxy into it through one protocol table (`ctx-protocol.ts`), so the two runtimes differ only in transport. Its router is served over the IPC channel as real HTTP on virtual sockets (`isolated-router.ts`, `child/virtual-server.ts`), with credentials stripped going in and a sandboxing CSP added coming out. Programs in `allow.run` are started by the host (`run-broker.ts`); `allow.net` is enforced by a guard inside the child (`child/net-guard.ts`), not an OS firewall. A watchdog stops a hung child, and an exit DorkOS did not ask for runs the full stop bookkeeping, then restarts on a 1 s / 5 s / 30 s backoff until a third inside 10 minutes leaves it stopped (`restart-policy.ts`). Only the extension's own child, and programs it started, are ever signalled. Its client bundle is not isolated. Its agent tools cross the same boundary (`tools.handle` is a `reverse` member of the table): the dispatcher binds a stub through the real `ctx.tools.handle`, so the registry's gate, the per-tool deadline, the result cap and path redaction all stay in the host's invoke wrapper, and the deadline's abort reaches the child as a `cancel` that aborts the handler's `call.signal`. When the child dies, the host's `onGone` hook takes its tools out of the registry before the dispatcher rejects the calls still waiting, and a restart contributes them again.

Author guide: `contributing/extension-authoring.md` ("Running separately"). Spec: `specs/isolated-extension-backends/`.

## Per-Agent Tool Visibility

**What a Blocked permission hides from an agent's tool list is decided by permissions (spec `agent-permissions`), not by a tool-group config.** The four `enabledToolGroups` manifest switches and the global `agentContext.*Tools` config section that used to gate this are retired (D13): what an agent may do — and therefore what it is shown and told about — now uses the state areas declared in `packages/shared/src/permissions/permission-areas.ts`: Rooms, Tasks & schedules, Other agents, Messages, Chat connections, Tools & packages, Extension tools, Own chat, To-dos, DorkOS settings, Safety limits, Permissions, and Reach & secrets. Files & commands is a separate trust-stop row, not a Blocked/Ask/Allowed area. The Claude Code launch resolver computes visibility for each turn:

```
resolveLaunch(...)                           // messaging/launch-resolver.ts
  -> resolveAgentHome(session.cwd ?? effectiveCwd, forAgent)
  -> resolveToolVisibilityFor(toolAgentPath)   // Permissions for the anchored tool identity
  -> toolDocGates(toolVisibility.blockedAreas)
  -> buildSystemPromptAppend(turnAgentPath, effectiveCwd, toolConfig, { ... })
  -> mcpServerFactory(session, sessionId, { hiddenToolNames, identity: toolIdentity, ... })
                                             // createDorkOsToolServer filters the registered list
```

### Two things happen from one resolution, so they cannot disagree

- **Tool registration.** `resolveToolVisibilityFor` (`services/core/capabilities/catalog/tool-visibility.ts`) resolves every gated action's permission with the SAME `resolvePermission` the tier/permission gate runs, over the same sources. An action that resolves to Blocked after its action and area overrides is added to `hiddenToolNames`; `createDorkOsToolServer` filters the in-session MCP server's tool list against it (`mcp-tools/index.ts`), so a Blocked tool is **not registered for that session** — not merely undocumented. The external `/mcp` server and the runtime MCP listener used by Codex/OpenCode use the same filter. A Blocked area is listed in the prompt only when it still has Blocked actions; action-level exceptions can leave tools visible within it.
- **Tool documentation.** `toolDocGates(blockedAreas)` (`messaging/tool-doc-gates.ts`) decides which tool-doc sections `buildSystemPromptAppend` includes. Its gates are `tasks`, `messages`, `relay`, `mesh`, `adapter` and `packages`; Tasks, Relay and adapter also check the current server feature flags. Messages gates the chat tools, while Relay gates their notification paragraph. `renderBlockedAreaLines` adds one line per Blocked area to the prompt, naming the tool the agent can ask past Blocked with (`request_permission`), so a hidden area is one the agent knows exists and knows how to ask for.

Hiding is still a courtesy to the agent, not the enforcement: the tier/permission gate resolves on every call regardless of what the tool list showed, so permission changes affect subsequent calls even when the agent still has an older tool list. Lists refresh when rebuilt for a turn. A warm Claude Code process normally relaunches when its tool-surface digest changes, but background work can defer that relaunch; the call gate still enforces the current permission meanwhile. See `apps/server/src/services/core/capabilities/catalog/tool-visibility.ts` and `apps/server/src/services/runtimes/claude-code/sessions/persistent-dispatch.ts`. `resolveCallPermission` resolves Blocked, Ask or Allowed inside `registry.invoke`, `authorizeCapability` and the MCP tool gate's `runGate`, so both MCP servers converge on the same answer that decided the list. The per-agent `roomsManage` grant this section used to describe (ADR-260828-123331) is folded into `permissions.areas.rooms` on read and by the boot-time upgrade sweep, the same way `enabledToolGroups` and `tierCeiling` are (`contributing/configuration.md#boot-time-permission-retirements`). `contributing/agent-operator-surface.md` has the identity rule that goes with the tier gate.

### What DOR-519 already established, and still holds

Before the permission-areas system existed, this section described a stronger-looking but mistaken mechanism: the resolved tool-group config also produced an SDK `allowedTools` array. That was a misreading of the option — `allowedTools` auto-approves the names in it rather than restricting them — and the wiring is long gone (`buildAllowedTools` no longer exists; a test in `claude-code-runtime.test.ts` fails if anything sets `allowedTools` again). The lesson it left behind is still the operative one: **consequence is gated by tier in `registry.invoke`, below every caller, never by a list of names a tool-visibility mechanism can rewrite.** `tasks_delete` and `mesh_unregister` — the `destructive` tools a stale `allowedTools` list once exposed — are gated in the handler by `gateHandRegisteredMcpTools` (DOR-468), a layer neither the old `allowedTools` nor today's `hiddenToolNames` filter is asked to reach. (Scoped deliberately: `marketplace.uninstall`, `marketplace.link`, `operator.update_agent_boundaries`, `operator.update_agent_execution` and `operator.update_agent_config` are `destructive` too, but they were never in a tool group, so no such list ever held them.) See ADR-0070 and ADR-260726-171347 for the full history.

### Files

| File                                                                         | Purpose                                                   |
| ---------------------------------------------------------------------------- | --------------------------------------------------------- |
| `apps/server/src/services/core/capabilities/catalog/tool-visibility.ts`      | `resolveToolVisibility()` / `resolveToolVisibilityFor()`  |
| `apps/server/src/services/runtimes/claude-code/messaging/tool-doc-gates.ts`  | `toolDocGates()` — which prompt blocks an agent gets      |
| `apps/server/src/services/runtimes/claude-code/messaging/context-builder.ts` | Agent-aware block gating, peer agents block               |
| `apps/server/src/services/runtimes/claude-code/mcp-tools/index.ts`           | Filters the in-session MCP tool list by `hiddenToolNames` |
| `packages/shared/src/permissions/`                                           | Area registry, presets, resolver, HTTP DTOs               |

## Module Layout

Use [project structure](project-structure.md) for the repository map and [system architecture](system-architecture.md#key-files) for cross-system entry points. The composition roots are `apps/server/src/index.ts` for local services and `apps/server/src/services/spaces/app.ts` for the independent Community API.

| Area                  | Location                                                                                                                     | Responsibility                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Client                | `apps/client/src/layers/`                                                                                                    | FSD layers; transport implementations live under `shared/lib/`                  |
| Local API             | `apps/server/src/routes/`                                                                                                    | HTTP operations plus session, room and global socket entry points               |
| Stream infrastructure | `apps/server/src/services/core/streams/`                                                                                     | Wire sinks, replay cursors and authenticated WebSocket upgrade routing          |
| Agent execution       | `apps/server/src/services/runtimes/`                                                                                         | Claude Code, Codex, OpenCode, Doe and test runtimes                             |
| Turn orchestration    | `apps/server/src/services/session/`                                                                                          | Dispatch, durable queues and shared session services                            |
| Local coordination    | `services/rooms/`, `tasks/`, `relay/`, `mesh/` under the server                                                              | Rooms, scheduling, message routing and discovery                                |
| Replaceable backends  | `services/connectors/`, `communities/`, `memory/` under the server                                                           | Account actions, remote community seam and agent memory                         |
| Package delivery      | `services/marketplace/`, `extensions/`, `harness/` under the server                                                          | Transactions, activation and harness projection                                 |
| Independent Community | `services/spaces/` under the server (the only placement, ADR `261122-173853`); `apps/space/` (image, migrations, test tiers) | Hono API, browser, PostgreSQL and blob storage                                  |
| Cloud contract        | `packages/cloud-api/`                                                                                                        | Public schemas, routes and a fetch client; no private implementation dependency |

## Claude Code Binary Resolution

`ClaudeCodeRuntime` resolves the binary path dynamically via `resolveClaudeCliPath()`:

1. An explicit `DORKOS_CLAUDE_CLI_PATH` (the packaged desktop app hands over the binary it unpacked)
2. The SDK's bundled, version-matched native binary (preferred — avoids requiring a separate install), remapped from `app.asar` to `app.asar.unpacked` when the resolved path lands inside the archive
3. A binary the one-click install put under `<dorkHome>/runtimes/claude-code`
4. Fall back to a `claude` on PATH (resilience for when the bundled optional dependency failed to install)
5. Otherwise `undefined` (let the SDK resolve)

The readiness probe (`resolveClaudeBinaryPath`) walks the same rungs, differing only in using the bounded async PATH lookup, so the setup screen and a session resolve by one rule rather than two (DOR-1334). A live runtime keeps the binary it resolved and re-checks rungs 1–3 only while it has none, which is what lets a one-click install reach the next session without a restart.

The resolved path is passed via `pathToClaudeCodeExecutable` in SDK options.

## Data Directory Resolution

All persistent DorkOS state lives under a single data directory (`dorkHome`). Resolution is handled by `apps/server/src/lib/dork-home.ts`:

```
resolveDorkHome() priority:
  1. DORK_HOME env var     — explicit override (wins in any environment)
  2. .temp/.dork/ (cwd)    — dev default (keeps state out of ~)
  3. ~/.dork/              — production default
```

**Broadcast pattern**: `index.ts` calls `resolveDorkHome()` once at startup, sets `process.env.DORK_HOME`, then passes the resolved path to all services as a required parameter.

**Required-parameter convention**: Server services (`ConfigManager`, `initLogger`, etc.) accept `dorkHome` or `logDir` as a **required** `string` parameter — no fallback chains. This prevents dev state from silently leaking to `~/.dork`.

**ESLint guardrail**: `no-restricted-imports` in the server's `eslint.config.js` bans importing `homedir` from `os` in `apps/server/src/**/*.ts` (with a carve-out for `lib/dork-home.ts`). See `.claude/rules/dork-home.md`.

**Packages**: `packages/*/` may use `os.homedir()` as standalone/test safety nets. The server always overrides via constructor options.

## Configuration System

DorkOS uses a persistent JSON config file at `~/.dork/config.json` for user preferences. The config system spans three layers: schema, service, and CLI.

### Config File

Location: `~/.dork/config.json` (created automatically on first run). Format:

```json
{
  "version": 1,
  "server": { "port": 4242, "cwd": null, "boundary": null },
  "tunnel": { "enabled": false, "domain": null, "authtoken": null, "auth": null },
  "ui": { "theme": "system" },
  "logging": { "level": "info", "maxLogSizeKb": 500, "maxLogFiles": 14 },
  "relay": { "enabled": true, "dataDir": null },
  "scheduler": { "enabled": true, "maxConcurrentRuns": 1, "timezone": null, "retentionCount": 100 },
  "mesh": { "scanRoots": [] },
  "permissions": { "preset": null, "defaults": { "areas": {}, "actions": {} } }
}
```

### Schema (`packages/shared/src/config-schema.ts`)

`UserConfigSchema` (Zod) defines all config fields with defaults and constraints. Exports:

- `UserConfig` type (inferred from schema)
- `USER_CONFIG_DEFAULTS` (parsed defaults for `conf` constructor)
- `SENSITIVE_CONFIG_KEYS` (fields that trigger warnings: `tunnel.authtoken`, `tunnel.auth`)

### ConfigManager Service (`apps/server/src/services/core/config-manager.ts`)

Singleton service wrapping the `conf` library for atomic JSON I/O. Key behaviors:

- **Initialization**: `initConfigManager(dorkHome)` creates the singleton. `dorkHome` is required — no fallback chain. Called at server startup and in CLI subcommands.
- **Validation**: Uses Ajv (via `conf`) for write-time validation and Zod for explicit `validate()` calls.
- **Corrupt config recovery**: A `conf` constructor throw is classified before anything is replaced (`classifyConfigLoadFailure`). A failure the file caused (bad JSON, schema violation, or a deterministic throw that survives the retry staircase) backs the file up to `config.json.bak`, recreates with defaults, and re-applies the DOR-584 protections. A failure the OS caused (any errno error: `EMFILE`, `EACCES`, `EBUSY`, …) never replaces the file, however long it lasts: it is retried, then raised as `ConfigUnreadableError` and the server exits. Behind both, an absolute rule: nothing is replaced unless the file was read first, so a misclassified failure still cannot destroy anything. See [configuration.md → Error Recovery](configuration.md#error-recovery).
- **First-run detection**: `isFirstRun` flag based on whether config file existed before construction.
- **Sensitive field warnings**: `setDot()` returns `{ warning }` for keys in `SENSITIVE_CONFIG_KEYS`.

### Precedence Chain

When the CLI starts the server, config values are resolved in this order (highest priority first):

```
CLI flags (--port, --tunnel, --dir)
  > Environment variables (DORKOS_PORT, TUNNEL_ENABLED, etc.)
    > Config file (~/.dork/config.json)
      > Built-in defaults (from UserConfigSchema)
```

The CLI reads from `ConfigManager` and sets environment variables before importing the server, so the server always reads from `process.env`.

### REST API Integration

`PATCH /api/config` accepts partial config objects, deep-merges with current config, validates via `UserConfigSchema.safeParse()`, and persists via `ConfigManager`. Returns warnings for sensitive fields, and answers with the curated disclosure snapshot rather than the stored file, so no credential rides the response body (DOR-1740).

### CLI Subcommands

- `dorkos config` / `config list` / `config get <key>` / `config set <key> <value>` / `config reset [key]` / `config edit` / `config path` / `config validate`
- `dorkos init` -- Interactive setup wizard (uses `@inquirer/prompts`). Supports `--yes` for non-interactive defaults.

Both subcommands initialize `ConfigManager` independently and exit before starting the server.

## Server Utilities

### Default Working Directory Resolution (`apps/server/src/lib/resolve-root.ts`)

`DEFAULT_CWD` is the single source of truth for the server's default working directory. It prefers the `DORKOS_DEFAULT_CWD` environment variable (set by the CLI or tests) and falls back to the repository root resolved from `lib/resolve-root.ts`'s own location.

```typescript
export const DEFAULT_CWD: string = env.DORKOS_DEFAULT_CWD ?? path.resolve(thisDir, '../../../');
```

This replaced the previous pattern where each route computed its own fallback path, centralizing vault root logic.

### CORS Configuration (`DORKOS_CORS_ORIGIN`)

The server reads `DORKOS_CORS_ORIGIN` from the environment — a comma-separated list of extra origins. It is ADDITIVE (DOR-1711): the listed origins join the loopback dev origins, the live tunnel and the same-origin branch rather than replacing them, so naming a production origin never locks the operator out of `localhost` or out of the port their container is published on. A `*` is not an allowlist and is ignored with a warning, on every surface.

Every surface honours the variable through one parser (`parseConfiguredOrigins`): CORS, the three MCP mounts and the WebSocket upgrade all reach it as branch 3 of `isTrustedBrowserOrigin` — the single origin policy since DOR-1711 — and Better Auth's CSRF allowlist reads it separately (`resolveAuthTrustedOrigins`, DOR-1744). The auth list drops wildcard-pattern and empty entries so it can never be wider than the CORS one. `resolveTrustedOrigins()` itself is deliberately unchanged: `routes/extensions-person-bar.ts` reads it and must not consult the operator's CORS list.

### Dynamic Model List (`GET /api/models`)

Models are served dynamically from the resolved runtime's `getSupportedModels()` rather than being hardcoded, so the list reflects SDK updates on its own. The `models.get` capability (`services/core/runtime-doors/runtime-menu-capabilities.ts`) resolves `?runtime=` > `?sessionId=` > the registry default and returns `{ models: ModelOption[] }`. Nothing here is Claude-specific: a `runtimes.default` of `codex` or `opencode` returns that runtime's catalog.

## Build Configuration

### Standalone Web (`apps/client/vite.config.ts`)

Standard Vite React build. Server compiled separately via `tsc`.

### CLI Package (`packages/cli/scripts/build.ts`)

3-step esbuild pipeline producing a standalone npm-installable CLI:

1. **Vite client build** — `apps/client/` React SPA to `dist/client/`
2. **esbuild server bundle** — `apps/server/` + workspace packages to `dist/server/index.js` (ESM, node built-ins externalized)
3. **esbuild CLI entry** — `packages/cli/src/cli.ts` to `dist/bin/cli.js` (with shebang)

**Native dependencies:** `better-sqlite3` (via `@dorkos/db`) and `node-pty` (via the CLI) are required at runtime but cannot be inlined by esbuild. They are direct dependencies in `packages/cli/package.json` so `npm install -g` installs them. `node-pty` ships no Linux prebuilds and compiles via node-gyp. `better-sqlite3` 13 carries its own SQLite and one ready-made binary per platform; its Linux (glibc) binaries need glibc 2.34 or newer. Install environments need build tools (`python3`, `build-essential` on Linux — no `libsqlite3-dev`; Xcode CLI tools on macOS).

**Docker image:** One multi-stage `Dockerfile` at the repo root produces these build targets, plus `hub` and `hub-smoke`:

| Target                | Purpose                                                                 | Command                                |
| --------------------- | ----------------------------------------------------------------------- | -------------------------------------- |
| `smoke`               | CLI install smoke test (`--version`, `--help`, `--post-install-check`)  | `pnpm smoke:docker`                    |
| `integration`         | Full integration test — starts server, validates API + client endpoints | `pnpm smoke:integration`               |
| `runtime`             | Published product image — starts a DorkOS server on `DORKOS_PORT`       | `pnpm docker:build && pnpm docker:run` |
| `space`               | The space server's image (`ghcr.io/dork-labs/dorkos-community`)         | `docker build --target space .`        |
| `builder` / `install` | Internal stages — toolchain + global npm install, not run directly      | —                                      |

`runtime` is the last stage, so a bare `docker build .` produces it. Install mode is selected by the `INSTALL_MODE` build arg: `tarball` (local build, default) or `npm` (published package). Use `pnpm smoke:npm` to run the integration target against the published npm package. The `integration` and `runtime` targets set `DORKOS_HOST=0.0.0.0` to enable Docker port forwarding.

The GitHub Actions workflow (`.github/workflows/cli-smoke-test.yml`) runs smoke tests on bare Ubuntu runners (Node 22/24 matrix), Docker smoke tests, and full integration tests on every push to main.

## A2A Gateway

The A2A gateway (`packages/a2a-gateway/src/`) exposes DorkOS agents to external A2A-compatible clients using Google's Agent-to-Agent protocol. It is gated on the `a2a.enabled` setting (default `false`, switchable from Settings -> Advanced -> Experiments), with `DORKOS_A2A_ENABLED` overruling that setting in both directions when present, and requires only the mesh (the agents its cards list). It does not touch Relay: no `relay.agent.*` publish, no reply subjects, no task table, no response timeout. A task is a run (spec `send-to-an-agent` §11).

### Key Modules

| Module                    | Purpose                                                                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-card-generator.ts` | Generates A2A Agent Cards from Mesh agent manifests                                                                                                       |
| `send-request-handler.ts` | The SDK's request handler, backed by the caller's `A2aSendPort`: `message/send` is `agent.send`, `tasks/get` is `runs.get`, `tasks/cancel` is `runs.halt` |
| `task-states.ts`          | Maps a run's state onto an A2A task state                                                                                                                 |
| `wire-agent.ts`           | Maps the A2A wire shapes (v1.0 and v0.3) to and from the SDK's model                                                                                      |
| `http-handlers.ts`        | Fetch-style handlers (web `Request` in, `Response` out) for the A2A endpoints, over the SDK's `JsonRpcTransportHandler`                                   |

### Data Flow

```
External A2A Client → POST /a2a (JSON-RPC)
  → routes/a2a.ts (credential check names the caller) → routes/a2a-send-port.ts (A2aSendPort bound to that caller)
  → http-handlers → send-request-handler → agent.send / runs.get / runs.halt / the run's own stream
```

`messageId` is the idempotency key and `contextId` the conversation key (made from the `messageId` when absent). The caller is set by the routes from what the credential check verified, so the send's own rules (send policy, limits, level, marks) apply per caller. Cards list only agents the caller's send policy admits; another agent's card is `404`. A peer (the `MCP_API_KEY` override key, the local token) is not admitted by default: the owner turns on **Who can message this agent directly → Outside peers** per agent, or gives each peer its own program key. An audit row is written each time A2A mounts at boot, naming whether `a2a.enabled` or `DORKOS_A2A_ENABLED` turned it on.

### Auth

Guarded by `honoMcpAuth('a2a')` — the same credential acceptors the MCP endpoint uses (`MCP_API_KEY` override → per-user key or session → legacy compat key → the local token while login is off). The surfaces differ only in what happens when none matches. **Login off:** A2A leaves `GET` agent-card discovery open and `401`s every JSON-RPC `POST`, where `/mcp` applies its read-only tool carve-out instead. **Login on:** A2A `401`s both, card discovery included, and `/mcp` has no tokenless path either — but `sessionGate` covers only `/api/*` and `/mcp`, so it never runs on `/a2a` and the `MCP_API_KEY` override still reaches this surface.

### Server Integration

Routes are mounted on the Hono chain by `apps/server/src/routes/a2a.ts` (registered in `http/hono-api.ts` when A2A is on); the gateway itself imports no web framework:

- `GET /.well-known/agent-card.json` — Fleet Agent Card (mounted at app root)
- `GET /a2a/agents/:id/card` — Per-agent Agent Card
- `POST /a2a/agents/:id` — Per-agent JSON-RPC 2.0 endpoint (the `url` on each per-agent card)
- `POST /a2a` — Fleet JSON-RPC 2.0 endpoint (needs `metadata.agentId`)

## Relay

The Relay message bus (`packages/relay/src/`) provides inter-agent messaging and external channel integration. It decouples agents from direct communication concerns using a subject-based pub/sub model inspired by NATS JetStream.

Relay is the delivery engine, not the record. Under ADR `261017-211859` the conversation log is the record; the Maildir store described below is how delivery works today, carries delivery only, takes nothing new, and retires. Do not build a new feature on Maildir.

### RelayCore

`RelayCore` (`packages/relay/src/relay-core.ts`) is the main entry point that composes all sub-modules into a single API. It is constructed with a `RelayOptions` object and initialized via `await relayCore.init()` which runs SQLite migrations and starts the Maildir file watchers.

Key sub-modules composed by RelayCore:

| Module                  | Purpose                                                                        |
| ----------------------- | ------------------------------------------------------------------------------ |
| `MaildirStore`          | Atomic Maildir-based message storage (tmp/ → new/ rename)                      |
| `SqliteIndex`           | SQLite message history with status queries. Uses `@dorkos/db` Drizzle instance |
| `EndpointRegistry`      | Tracks Maildir endpoints by subject + SHA256 hash                              |
| `SubscriptionRegistry`  | In-process push subscriptions dispatched by chokidar watchers                  |
| `WatcherManager`        | chokidar watchers on each endpoint's `new/` directory                          |
| `DeadLetterQueue`       | O(1) SQLite-backed dead-letter lookup; separate from message history           |
| `AccessControl`         | Per-subject access control rules (allow/deny by sender pattern)                |
| `DeliveryPipeline`      | Staged delivery: rate limit → circuit breaker → backpressure → Maildir write   |
| `AdapterDelivery`       | Adapter delivery: `relay.agent.*` detached, other subjects awaited (120 s)     |
| `SignalEmitter`         | Lifecycle signal broadcasting for Mesh bridge integration                      |
| `RateLimiter`           | Per-sender sliding window rate limiting                                        |
| `CircuitBreakerManager` | Per-endpoint circuit breaker (CLOSED / OPEN / HALF_OPEN states)                |

### Relay Publish Pipeline — Unified Fan-Out

The `RelayCore.publish()` method uses a unified fan-out model: both Maildir endpoints and adapter delivery are attempted before any dead-letter decision is made. This ensures adapter-only subjects (like `relay.agent.*` handled by `ClaudeCodeAdapter`) receive messages even when no Maildir endpoints are registered.

Pipeline steps:

1. Validate subject format
2. Access control check
3. Rate limit check (per-sender)
4. Build envelope with budget
5. Deliver to matching Maildir endpoints (may be zero)
6. Deliver to matching adapter via `deliverToAdapter()` (`relay.agent.*` detached; other subjects awaited under a 120 s timeout)
7. Dead-letter only when `deliveredTo === 0` and no matching endpoints exist

Adapter delivery includes SQLite indexing (with `adapter:` prefixed endpoint hash) for audit trail completeness.

**Known edge case — POST/SSE race:** When a client sends a message via POST and simultaneously establishes an SSE subscription, there is a window where the subscription may not yet be active when the response arrives. The subscription dispatch in `publish()` mitigates this for most cases, but it is not guaranteed for the very first message. This is a known limitation, not a bug.

### Adapter System

**`RelayAdapter` interface** (`packages/relay/src/types.ts`) — the plugin contract every adapter must implement:

```typescript
interface RelayAdapter {
  id: string;
  subjectPrefix: string | readonly string[];
  displayName: string;
  start(relay: RelayPublisher): Promise<void>;
  stop(): Promise<void>;
  deliver(subject, envelope, context?): Promise<DeliveryResult>;
  getStatus(): AdapterStatus;
  testConnection?(): Promise<{ ok: boolean; error?: string }>;
}
```

**`AdapterRegistry`** (`packages/relay/src/adapter-registry.ts`) manages adapter lifecycle. On `register()`, the registry performs a zero-downtime hot-reload: starts the new adapter, swaps it in, then stops the old adapter. `Promise.allSettled()` is used on `shutdown()` so one adapter crashing never blocks others.

**The adapter plugin loader** (`loadAdapters()` in `packages/relay/src/adapter-plugin-loader.ts`) loads adapters from three sources:

1. Built-in adapters (factory map)
2. npm packages (`plugin.package` field in config — dynamic `import(packageName)`)
3. Local file paths (`plugin.path` field — dynamic `import(pathToFileURL(absolutePath))`)

Loading errors are non-fatal: the loader warns and skips the failing adapter.

**`AdapterManager`** (`apps/server/src/services/relay/adapter-manager.ts`) is the server-side lifecycle manager. It:

- Loads config from `~/.dork/relay/adapters.json` and watches for changes via chokidar (hot-reload)
- Delegates adapter instantiation to `adapter-factory.ts` and `adapter-plugin-loader.ts`
- Masks password fields (`configFields[].type === 'password'`) in API responses (`maskSensitiveFields`)
- Initializes and owns the `BindingStore` and `BindingRouter` subsystems (when `relayCore` is provided)
- Preserves password fields across config updates (`mergeWithPasswordPreservation`)

**Adapter data flow:**

```
Inbound:  External message → Adapter.handleInbound() → RelayCore.publish() → Maildir fan-out
Outbound: RelayCore.publish() → AdapterRegistry.deliver() → Adapter.deliver() → External API
```

**Built-in adapters:**

| Adapter             | Library                  | Transport                               | Subject Prefix                          |
| ------------------- | ------------------------ | --------------------------------------- | --------------------------------------- |
| `TelegramAdapter`   | grammY                   | Long polling / webhook                  | `relay.human.telegram.*`                |
| `SlackAdapter`      | Slack Bolt               | Socket Mode                             | `relay.human.slack.*`                   |
| `WebhookAdapter`    | Native HTTP              | HTTP POST + HMAC-SHA256 (outbound only) | `relay.webhook.*`                       |
| `ClaudeCodeAdapter` | Every registered runtime | In-process                              | `relay.agent.>`, `relay.system.tasks.>` |

### ClaudeCodeAdapter

`ClaudeCodeAdapter` (`packages/relay/src/adapters/claude-code/claude-code-adapter.ts`) is the runtime adapter that bridges Relay to agent sessions. It replaces the earlier `MessageReceiver` bridge and plugs into `AdapterRegistry` alongside external adapters.

**The name is historical; it drives every runtime** (DOR-1614). `claude-code` is the id of the built-in entry in every install's `adapters.json`, so renaming the class would leave a class and a persisted config type disagreeing. Everything below it — `agent-handler.ts`, `task-handler.ts`, `approval-handler.ts` — speaks only `AgentRuntimeLike` and `StreamEvent`, so the adapter holds a runtime-type → runtime map and picks one PER MESSAGE from what the message names: the runtime segment of a `relay.agent.<runtimeType>.<sessionId>` subject, or a task dispatch's own `runtime` field. A message naming a runtime this build did not register is refused with a message saying so, never quietly run on another one.

It handles two subject prefixes:

- `relay.agent.>` — delivers messages to an existing agent session (via the runtime's `sendMessage()`)
- `relay.system.tasks.>` — dispatches Tasks scheduler jobs (via the runtime's `sendMessage()`)

It also **subscribes** to two control subjects — `relay.system.approval.>` (tool approvals) and `relay.control.task-cancel.>` (run stop requests). Both must reach a turn that is already holding one of the adapter's concurrency slots, which delivery cannot do.

On deliver, it extracts payload content via shared `extractPayloadContent()` utilities, streams the SDK response back to the `replyTo` subject as individual `StreamEvent` chunks, and records delivery spans in `TraceStore`.

### Adapter catalog and bindings

The adapter catalog (`AdapterManifest`, `ConfigField`, `GET /api/relay/adapters/catalog`) lets people set up adapter instances without editing JSON, and the binding subsystem (`BindingStore` + `BindingRouter`, most-specific-first resolution, `per-chat` / `per-user` / `stateless` session strategies, bridged bindings into rooms) routes inbound chat messages to the right agent session. Both are documented in full in [relay-adapters.md](relay-adapters.md#adapter-catalog), alongside the delivery pipeline and its timeouts.

## Relay Message Routing (on by default)

When the Relay feature flag is on — which it is unless `relay.enabled` is set false or `DORKOS_RELAY_ENABLED=false` — Tasks (scheduled) message flows are routed through the Relay message bus instead of calling the runtime directly. The web client uses HTTP message commands and its durable WebSocket event stream regardless of this flag; SSE remains available to HTTP consumers.

### Tasks Dispatch Flow

```
SchedulerService → relay.publish('relay.system.tasks.{scheduleId}')
  → ClaudeCodeAdapter.deliver() (handleTasksDispatch) → runtime.sendMessage() → Claude SDK
```

### Message Tracing

Every `relay.publish()` records a `TraceSpan` in SQLite via `TraceStore` (in `apps/server/src/services/relay/trace-store.ts`). Spans are updated on delivery completion with status and timing. API: `GET /api/relay/messages/:messageId/trace`, `GET /api/relay/trace/metrics`.

## Mesh

The Mesh subsystem (`packages/mesh/src/`) provides agent discovery, registration, and lifecycle management. It enables DorkOS to detect and coordinate with other AI coding agents running on the same machine or network.

### Core Components

| Module                         | Purpose                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `mesh-core.ts`                 | Thin coordinator delegating to extracted modules (discovery, agent management, denial)                |
| `mesh-discovery.ts`            | Discovery & registration logic (`discover`, `register`, `registerByPath`)                             |
| `mesh-agent-management.ts`     | Agent CRUD, health computation, topology operations                                                   |
| `mesh-denial.ts`               | Denial list operations (`deny`, `undeny`, `list`)                                                     |
| `discovery/unified-scanner.ts` | Unified BFS async generator with detection strategies (claude-code, cursor, copilot, dork-manifest)   |
| `agent-registry.ts`            | SQLite-backed persistent registry of known agents (via `@dorkos/db` Drizzle instance)                 |
| `denial-list.ts`               | SQLite-backed denial list preventing re-discovery of denied paths                                     |
| `namespace-resolver.ts`        | Resolves agent namespaces from workspace paths for subject-based routing                              |
| `topology.ts`                  | `TopologyManager` — cross-namespace access rules and filtered topology views                          |
| `namespace-rule-store.ts`      | SQLite store of cross-namespace allow rules, projected one way into Relay                             |
| `default-access-rules.ts`      | The default Relay access rules every namespace gets; read by both `RelayBridge` and `TopologyManager` |
| `relay-bridge.ts`              | Optional bridge publishing lifecycle events to Relay subjects                                         |
| `health.ts`                    | `computeHealthStatus()` — active/inactive/stale thresholds from last heartbeat                        |
| `reconciler.ts`                | Reconciles newly discovered candidates against registry state                                         |
| `manifest.ts`                  | Reads/writes `.dork/agent.json` manifest files                                                        |

### Discovery Strategies

Three pluggable strategies detect different agent types:

| Strategy             | Detects                | Signal                                    |
| -------------------- | ---------------------- | ----------------------------------------- |
| `ClaudeCodeStrategy` | Claude Code workspaces | `.claude/` directory with `settings.json` |
| `CursorStrategy`     | Cursor editor sessions | `.cursor/` directory                      |
| `CodexStrategy`      | OpenAI Codex agents    | `.codex/` directory                       |

### Health Tracking

Agent health is computed from the `last_seen_at` timestamp in the agent registry, updated each time a heartbeat is received (`POST /api/mesh/agents/:id/heartbeat`):

| Status     | Threshold                                      |
| ---------- | ---------------------------------------------- |
| `active`   | Last heartbeat < 5 minutes ago                 |
| `inactive` | Last heartbeat 5–30 minutes ago                |
| `stale`    | Last heartbeat > 30 minutes ago, or never seen |

Health is returned by `GET /api/mesh/agents/:id/health` and aggregated by `GET /api/mesh/status` (`MeshStatus`).

### Namespace Isolation and Topology

`resolveNamespace()` (`packages/mesh/src/namespace-resolver.ts`) derives a namespace string from an agent's workspace path (e.g., `/home/user/projects/api-service` → `projects.api-service`). Namespaces are the unit cross-namespace access rules grant or deny between. Since DOR-2739 (ADR `261006-225605`), `services/mesh/seed-open-mesh.ts` writes one such rule, `* → *`, once per install at boot, whatever the permission preset — so agents in different namespaces can see each other by default, and a person who removes that rule in Team → Access is back to needing an explicit rule per pair.

`TopologyManager` stores cross-namespace access rules and applies per-agent visibility filtering when `getMeshTopology()` is called. `PUT /api/mesh/topology/access` creates or updates rules. The topology view is consumed by the `TopologyGraph` React Flow visualization in the client (`features/mesh/`).

### Server Integration

The server exposes Mesh on `/api/mesh` (always mounted, no feature flag): the capability mount serves the reads and a person's registry changes (`services/mesh/doors/mesh-capabilities.ts`, person-only writes), and `routes/mesh.ts` keeps the agent update and the heartbeat by hand. MCP tools in `services/runtimes/claude-code/mcp-tools/mesh-tools.ts` (projected for every runtime through the capability registry) allow agents to discover, register, deny, inspect, and query topology programmatically (`mesh_discover`, `mesh_register`, `mesh_deny`, `mesh_list`, `mesh_unregister`, `mesh_status`, `mesh_inspect`, `mesh_query_topology`).

### Lifecycle Hooks

`MeshCore` supports an `onUnregister(callback)` lifecycle hook for extensibility. The server wires cascade effects through this hook — for example, disabling Tasks schedules linked to the unregistered agent (see [Cascade Disable on Agent Unregister](#cascade-disable-on-agent-unregister)).

### Relay Bridge

When both Mesh and Relay are enabled, `RelayBridge` publishes lifecycle events (`agent.registered`, `agent.unregistered`, `agent.health_changed`) to Relay subjects, enabling cross-agent event subscriptions.

## Tasks

The Tasks subsystem provides cron-based agent scheduling. It lives entirely in `apps/server/src/services/tasks/` with state persisted to SQLite (`~/.dork/dork.db`) and JSON (`~/.dork/schedules.json`).

### Where a schedule lives

Being scheduled is a property of a FILE, not of a directory (ADR `260823-200724`): any `SKILL.md` carrying a `schedule:` block is a scheduled task. Discovery therefore watches the **skills roots** — `~/.dork/skills/` plus every registered agent's `<projectPath>/.agents/skills/` — and ignores every file in them that has no block. `.claude/skills/` is never watched: it is a projection Harness Sync writes FROM `.agents/skills/`, so watching it would discover every schedule twice.

The old task directories (`~/.dork/tasks/`, `<projectPath>/.dork/tasks/`) are **not scanned or watched** as of DOR-1486. `services/tasks/legacy-migration.ts` rewrites and moves what is in them on the first boot that finds them, re-keying each row (and its approval) in one transaction. A `SKILL.md` appearing in either directory afterwards is not discovered while the server runs — though the next start's migration does move it, since detection is by location and unconditional. Neither directory is a live import path. `~/.dork/tasks/` itself stays, holding the two system files that were never schedules: `scheduler.lock` and `presets.json`. The template gallery moved to `~/.dork/skills/templates/`, which is the one reserved directory name in the global root.

That module is the only place in the codebase that still knows the pre-block frontmatter shape. It is meant to go once no supported upgrade can still need it. It shipped in v0.65.0, which is now older than the 20 minor versions DorkOS supports upgrading from, so it can be removed. Its removal ticket, DOR-1491, was canceled in a backlog reset, so nothing tracks the removal now.

### Key Components

| Module                        | Purpose                                                                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `task-store.ts`               | SQLite database + JSON file for task and run state                                                                                           |
| `approvals/task-approvals.ts` | The approval lifecycle: record, withdraw, settle a changed schedule, carry a grant across a file move or key upgrade (`TaskStore.approvals`) |
| `sync/task-file-sync.ts`      | SKILL.md → row through the content gates, the pause when a file goes away, and the lookup by path (`TaskStore.fileSync`)                     |
| `task-scheduler-service.ts`   | Cron engine using `croner` with overrun protection and concurrency caps                                                                      |

### Dispatch Modes

- **Relay dispatch** (the default): the scheduler publishes to `relay.system.tasks.{taskId}` and `ClaudeCodeAdapter` runs the turn. `relay.enabled` defaults to **true** in user config, so this is what a fresh install does; `DORKOS_RELAY_ENABLED` overrides the config when it is set
- **Direct dispatch**: with Relay off (or failed to start), `TaskSchedulerService` calls the active runtime's `sendMessage()` itself

The two paths stop a run differently, which is why the difference matters
beyond trivia (DOR-808). A directly dispatched run is aborted in place — the
scheduler holds its `AbortController`. A relay-dispatched run is executing
inside the adapter, so `PATCH /api/tasks/runs/:id` publishes a
`task_cancel` payload to `relay.control.task-cancel.{runId}`; the adapter's
subscription aborts the run through the same path its time limit uses. Either
way the run record ends `cancelled` with `Run cancelled`, and the route answers
honestly — 200 when a runner took the request, 502 when nothing acknowledged it.

**`relay.control.` is a namespace, not a name.** Two things it is deliberately
not: it is not under `relay.system.tasks.`, which the adapter claims for
delivery — `deliver()` holds a concurrency slot for the whole run, so a stop
routed through it queues behind the run it is trying to end. And it is not under
`relay.system.` at all, because a subscriber counts as a DELIVERY unless it
explicitly refuses, and a passive watcher on `relay.system.>` (the removed
`GET /api/relay/stream` was one) only forwards what it sees — a watcher on a
stop's subject makes every Stop report success while nothing was stopped. The
namespace is reserved in the bus itself (`packages/relay/src/lib/reserved-subjects.ts`),
which both the agent tool surface and `POST /api/relay/endpoints` consult, and
`EndpointRegistry` refuses a `relay.control.*` mailbox outright with no opt-out.
Note what a mailbox there would actually do, since the obvious guess is wrong:
it would not swallow the stop — the Maildir watcher re-dispatches to the same
subscribers, so the handler still runs — but `deliveredTo` would count the
mailbox delivery, reproducing the false confirmation by another route. Finally,
the adapter refuses any stop whose `from` is not `relay.system.tasks.scheduler`;
that name must stay under `relay.system.`, because `POST /api/relay/messages`
rejects exactly the principals `isConsentExemptPrincipal` covers, and that is
what stops an HTTP caller asserting it.

A schedule one of our agents creates (an in-session `tasks_*` call, or `POST /api/tasks` with a verified agent token) is armed at once on a Trusted install and announced as `schedule.armed_by_agent` with Pause; on Careful, and from any caller the server cannot identify as ours, it enters `pending_approval` and waits for a person (ADR 261006-225605, `services/tasks/approvals/agent-trust.ts`). Schedules made from a file, a Shape or a package always park.

### Cascade Disable on Agent Unregister

When an agent is unregistered from Mesh, all Tasks schedules linked to that `agentId` are automatically disabled via `TaskStore.disableTasksByAgentId()`. Agent-linked schedule runs that cannot resolve the agent's project path fail with a descriptive error rather than falling back silently.

## Testing

All hooks and components use mock `Transport` objects injected via `TransportProvider` in test wrappers:

```typescript
function createMockTransport(overrides?: Partial<Transport>): Transport {
  return {
    listSessions: vi.fn().mockResolvedValue([]),
    createSession: vi.fn(),
    // ...all Transport methods (session, tasks, relay, mesh, agent identity, etc.)
    ...overrides,
  };
}

function createWrapper(transport: Transport) {
  return ({ children }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
}
```

This pattern replaces the previous relative `vi.mock()` approach, providing better type safety and more explicit test setup.
