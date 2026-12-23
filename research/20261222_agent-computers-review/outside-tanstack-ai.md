# TanStack AI: state as of 2026-12-22

Researched 2026-12-22 by web search and page fetches. Every fact cites a URL and the page's date. "Undated" means the page shows no date; it was fetched 2026-12-22. Docs pages under `tanstack.com/ai/latest` describe the 1.x line. Pages under `/v0/` are the old line.

Prior in-repo research, now out of date: `research/20261012_a2a-and-tanstack-ai.md` (2026-10-12) judged TanStack AI "still 0.x (0.68.0, RC)". It has since shipped 1.0 and added coding-agent adapters. That changes the fit question.

---

## 1. What it is now

**Identity**

- Tagline: "AI building blocks for TypeScript. We build the hard parts, you keep your stack." Source: [tanstack.com/ai/latest](https://tanstack.com/ai/latest) (undated, fetched 2026-12-22).
- Repo: [github.com/TanStack/ai](https://github.com/TanStack/ai), MIT, 3.4k stars, 464 forks, 48 open issues, 66 open PRs, 1,601 commits (undated, fetched 2026-12-22).
- npm description of `@tanstack/ai`: "A type-safe TypeScript AI SDK for streaming chat, tool calling, agents, structured outputs, and multimodal generation." Engines: Node >=18. Runtime dependencies include `@ag-ui/core` 1.0.0, `@standard-schema/spec` ^1.1.0, `@cfworker/json-schema`, `partial-json`, `fast-json-patch`. Optional peer: `@opentelemetry/api`. Source: [registry.npmjs.org/@tanstack/ai/latest](https://registry.npmjs.org/@tanstack/ai/latest) (fetched 2026-12-22).

**Release timeline**

| Milestone                                       | Date                       | Source                                                                                                              |
| ----------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| First npm publish (0.0.1)                       | 2025-12-04                 | [npm registry time field](https://registry.npmjs.org/@tanstack/ai) (fetched 2026-12-22)                             |
| Alpha blog post ("Your AI, Your Way")           | 2025-12-04                 | [TanStack blog](https://tanstack.com/blog/tanstack-ai-alpha-your-ai-your-way) (2025-12-04)                          |
| AG-UI compliance (targets AG-UI 0.0.52)         | 2026-05-17                 | [TanStack blog](https://tanstack.com/blog/ag-ui-compliance) (2026-05-17)                                            |
| Coding agents in sandboxes via `chat()`         | 2026-06-30                 | [TanStack blog](https://tanstack.com/blog/run-coding-agents-in-a-sandbox) (2026-06-30)                              |
| Beta ("The Switzerland of AI Tooling Grows Up") | 2026-06-09                 | [TanStack blog](https://tanstack.com/blog/tanstack-ai-beta) (2026-06-09)                                            |
| Release candidate                               | 2026-08-21                 | [TanStack blog](https://tanstack.com/blog/tanstack-ai-rc) (2026-08-21)                                              |
| `@tanstack/ai` 1.0.0 on npm                     | 2026-10-22                 | [npm registry](https://registry.npmjs.org/@tanstack/ai) (fetched 2026-12-22)                                        |
| 1.0 blog post ("Still Your AI, Still Your Way") | 2026-10-23                 | [TanStack blog](https://tanstack.com/blog/tanstack-ai-1-0) (2026-10-23)                                             |
| `@tanstack/ai` 1.8.0                            | 2026-11-20                 | [npm registry](https://registry.npmjs.org/@tanstack/ai); [GitHub releases](https://github.com/TanStack/ai/releases) |
| `@tanstack/ai` 1.12.0 / 1.13.0 / 1.13.1         | 2026-12-08 / 12-09 / 12-09 | [npm registry](https://registry.npmjs.org/@tanstack/ai)                                                             |
| **`@tanstack/ai` 1.15.0 (latest dist-tag)**     | **2026-12-16**             | [npm registry](https://registry.npmjs.org/@tanstack/ai) (fetched 2026-12-22)                                        |

About 15 minor versions in the eight weeks since 1.0, so 1.x moves fast but is semver-stable.

**Release status by part** (from the [1.0 post](https://tanstack.com/blog/tanstack-ai-1-0), 2026-10-23):

- "The core APIs are stable and ready for production. The new harness APIs are experimental."
- `@tanstack/ai-harness` and `@tanstack/ai-harness-cli` stay on 0.x, and "a minor release can change the API. Pin exact versions" ([harness overview](https://tanstack.com/ai/latest/docs/harness/overview.md), undated, fetched 2026-12-22).
- 1.0 dropped every API that 0.x had deprecated. `conversationId` became `threadId`. `body` became `forwardedProps`. `threadId` is now required on client and server. "A 1.0 client needs a 1.0 server."

**npm packages (partial list)**

- Core and clients: `@tanstack/ai`, `@tanstack/ai-client` (headless), `@tanstack/ai-react`, `-solid`, `-vue`, `-svelte`, `-preact`, `-remix`. Angular and "Octane" also appear in the docs. Sources: [GitHub README](https://github.com/TanStack/ai) (fetched 2026-12-22); [1.0 post](https://tanstack.com/blog/tanstack-ai-1-0).
- Model providers (README lists 16): `ai-openai`, `ai-anthropic`, `ai-gemini`, `ai-vertex`, `ai-ollama`, `ai-grok`, `ai-groq`, `ai-openrouter`, `ai-elevenlabs`, `ai-cartesia`, `ai-byteplus`, `ai-fal`, `ai-reactor`, `ai-worldlabs`, `ai-cloudflare`, `ai-neon`, plus `openaiCompatible`. The 1.0 post says "23 provider adapters" ([GitHub](https://github.com/TanStack/ai); [1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
- Coding-agent ("harness") adapters: `@tanstack/ai-claude-code` (`claudeCodeText`), `@tanstack/ai-codex` (`codexText`), `@tanstack/ai-opencode` (`opencodeText`), `@tanstack/ai-grok-build` (`grokBuildText`), `@tanstack/ai-acp` (`acpCompatible` / `acpCompatibleText`). Source: [Harnesses docs](https://tanstack.com/ai/latest/docs/sandbox/harnesses) (undated, fetched 2026-12-22).
- Agent and infrastructure: `@tanstack/ai-harness`, `@tanstack/ai-harness-cli`, `@tanstack/ai-sandbox`, `@tanstack/ai-sandbox-docker`, `@tanstack/ai-sandbox-local-process`, `@tanstack/ai-persistence`, `@tanstack/ai-durable-stream`, `@tanstack/ai-skills`, `@tanstack/ai-mcp`, `@tanstack/ai-vercel-compat`. Sources: [GitHub releases](https://github.com/TanStack/ai/releases); [coding agents docs](https://tanstack.com/ai/latest/docs/harness/coding-agents); [resumable streams docs](https://tanstack.com/ai/latest/docs/resumable-streams/overview.md) (undated, fetched 2026-12-22).
- `@tanstack/ai-claude-code` 1.4.0 has no runtime dependencies. Its peers are `@tanstack/ai` ^1.15.0 and `@tanstack/ai-sandbox` ^1.7.3. It describes itself as running "Claude Code as a chat backend with local tool execution and stateful sessions". The manifest does not list `@anthropic-ai/claude-agent-sdk`. Source: [npm](https://registry.npmjs.org/@tanstack/ai-claude-code/latest) (fetched 2026-12-22). The docs say the agent CLI must be installed in the sandbox (`npm install -g @anthropic-ai/claude-code`), so it most likely drives the CLI ([Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses)).

---

## 2. Architecture

### 2.1 Server: `chat()` and adapters

- `chat({ adapter, messages, threadId, runId?, tools, middleware, agentLoopStrategy, toolExecution, outputSchema, ... })` returns an async stream of AG-UI chunks. `toServerSentEventsResponse(stream)` turns it into an HTTP response ([Tools](https://tanstack.com/ai/latest/docs/tools/tools); [Durable Runs](https://tanstack.com/ai/latest/docs/sandbox/durable-runs), both undated, fetched 2026-12-22).
- Adapters are split by activity (text, image, embeddings, video, speech, and so on) for tree-shaking ([Community Adapters Guide](https://tanstack.com/ai/latest/docs/community-adapters/guide), undated, fetched 2026-12-22).
- **Writing a custom text adapter:** extend `BaseTextAdapter` from `@tanstack/ai/adapters` and implement two methods:
  - `async *chatStream(options: TextOptions<Opts>): AsyncIterable<AdapterYieldChunk>`. It receives messages, tools, `runId`, `threadId`, and `abortController`.
  - `structuredOutput(options): Promise<{ data, rawText }>`.
  - A minimal adapter yields `RUN_STARTED`, then `TEXT_MESSAGE_START`, `TEXT_MESSAGE_CONTENT`…, `TEXT_MESSAGE_END`, then `RUN_FINISHED`. For tools it yields `TOOL_CALL_START`, `TOOL_CALL_ARGS`, and `TOOL_CALL_END`.
  - Source: [Community Adapters Guide](https://tanstack.com/ai/latest/docs/community-adapters/guide).
  - Nothing requires the backend to be an LLM. The harness adapters (Claude Code, Codex, ACP) are exactly this kind of non-LLM backend: "A harness adapter starts that agent and converts its output into `chat()` stream chunks" ([Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses)).
- `acpCompatible` is described as "the harness version of `openaiCompatible`". It turns any Agent Client Protocol agent into a `chat()` adapter ([Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses)). The June post lists gemini, Cursor, Goose, Cline, OpenHands, Qwen Code, Kimi CLI and Pi as ACP agents ([blog](https://tanstack.com/blog/run-coding-agents-in-a-sandbox), 2026-06-30).
- Harness adapters declare `requires: [SandboxCapability]`. Without the `withSandbox(...)` middleware, `chat()` fails at the call site ([Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses)).

### 2.2 Stream protocol: AG-UI

- "Native AG-UI, in both directions" ([TanStack vs Vercel comparison](https://tanstack.com/ai/latest/docs/comparison/vercel-ai-sdk.md), undated, fetched 2026-12-22).
- **Client to server:** the request is the AG-UI `RunAgentInput` envelope: `threadId`, `runId`, `state`, `messages`, `tools`, `context`, `forwardedProps`, and `data` (kept as a legacy mirror). `threadId` lasts per conversation, and `runId` is new for each send. `chatParamsFromRequest` validates the request against `RunAgentInputSchema` ([AG-UI compliance post](https://tanstack.com/blog/ag-ui-compliance), 2026-05-17).
- **Server to client: event types.** Source: [Stream Events docs](https://tanstack.com/ai/latest/docs/chat/stream-events.md), undated, fetched 2026-12-22.
  - `RUN_STARTED` {threadId, runId}
  - `TEXT_MESSAGE_START` {messageId, role}, `TEXT_MESSAGE_CONTENT` {messageId, delta}, `TEXT_MESSAGE_END` {messageId}
  - `TOOL_CALL_START` {toolCallId, toolCallName}, `TOOL_CALL_ARGS` {toolCallId, delta}, `TOOL_CALL_END` {toolCallId}. In process, `TOOL_CALL_END` carries `input`; on the wire the args travel in `metadata.tanstack.args`.
  - `TOOL_CALL_RESULT`. Not listed on the stream-events page, but the ACP adapter docs say tool content stays in "the `TOOL_CALL_RESULT` payload" ([ACP-Compatible docs](https://tanstack.com/ai/latest/docs/adapters/acp-compatible), undated, fetched 2026-12-22).
  - `REASONING_*` and `REASONING_ENCRYPTED_VALUE` for thinking.
  - `TEXT_MESSAGE_CHUNK`, `TOOL_CALL_CHUNK`, `REASONING_MESSAGE_CHUNK`: single-chunk forms of start/content/end.
  - `STEP_STARTED` / `STEP_FINISHED` {stepName}
  - `CUSTOM` {name, value}
  - `SUBAGENT_STARTED` / `SUBAGENT_FINISHED` / `SUBAGENT_ERROR` {subagentRunId}. A suspended child ends with `outcome: { type: 'suspended' }`.
  - `RUN_FINISHED` {usage, metadata.tanstack.finishReason}
  - `RUN_ERROR` {code, errorType, status, requestId, metadata.tanstack.retryAfterMs}
- A run spans `RUN_STARTED` to `RUN_FINISHED` or `RUN_ERROR`, and "A thread collects many runs over its life" ([Stream Events](https://tanstack.com/ai/latest/docs/chat/stream-events.md)). 1.0 removed the old `[DONE]` marker: "End the run with a RUN_FINISHED event" ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
- **Named `CUSTOM` events** ([Custom Events Reference](https://tanstack.com/ai/latest/docs/protocol/custom-events), undated, fetched 2026-12-22):
  - `sandbox.file` {type create/change/delete, path, timestamp}, `sandbox.file.diff`, and `file.changed` {path, diff}
  - `<prefix>.session-id` {sessionId}, for example `claude-code.session-id`
  - `claude-code.synthetic-message`
  - `structured-output.start` and `structured-output.complete`
  - `ui-resource` (MCP Apps)
  - `code_mode:*`
  - `approval-requested`, marked deprecated and emitted by the Claude Code, OpenCode and ACP adapters
- **Interrupts (approvals):** kinds are `tool-approval`, `generic` and `unbound`. The server "ends the run with an `interrupt` outcome, with no final answer". The client resolves with `interrupt.resolveInterrupt(true|false|value)` and sends a `resume` batch on the next request ([Interrupts overview](https://tanstack.com/ai/latest/docs/interrupts/overview), undated, fetched 2026-12-22). In 1.0, `addToolApprovalResponse()` was removed in favour of `interrupts` / `resolveInterrupt()` ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
- **Transports** (client "connection adapters"). All carry the same chunks; "the choice is purely about transport". Source: [Connection Adapters](https://tanstack.com/ai/latest/docs/chat/connection-adapters.md) and [Transports overview](https://tanstack.com/ai/latest/docs/transports/overview.md), both undated, fetched 2026-12-22.
  - `fetchServerSentEvents` (default, POST plus `text/event-stream`)
  - `fetchHttpStream` (NDJSON)
  - `fetchJson`
  - `xhrHttpStream` (React Native)
  - `fetcher` (TanStack Start server function)
  - `stream` (any `AsyncIterable<StreamChunk>`, in process)
  - `rpcStream` (Cap'n Web, gRPC-Web, tRPC)
  - `webSocket`: "One long-lived, resumable WebSocket for many runs"
  - custom `subscribe`/`send` for a persistent channel (BroadcastChannel, a worker)
  - custom `connect`
  - Rules for custom transports: honour `abortSignal`, and the server must emit `RUN_FINISHED` or the client never learns the turn ended.

### 2.3 Tools

- One `toolDefinition({ name, description, inputSchema, outputSchema })`, then `.server(fn)` or `.client(fn)`. "Define a tool once. Run it on either side." Schemas: Zod in examples; "Any Standard Schema library or a plain JSON Schema also works" ([Tools](https://tanstack.com/ai/latest/docs/tools/tools); [homepage](https://tanstack.com/ai/latest)).
- Loop: `chat()` sends the tool schemas, validates the model's input, runs `.server()`, returns the result, and repeats (the "agentic cycle"). Server tools in one turn run in parallel by default; `toolExecution: 'sequential'` runs them in order. The loop is governed by strategy functions such as `agentLoopStrategy: maxIterations(n)` ([Tools](https://tanstack.com/ai/latest/docs/tools/tools)).
- Approval: `needsApproval: true` on the tool definition raises a `tool-approval` interrupt. Client tools pause for approval first, then run in the browser ([Tool approval docs](https://tanstack.com/ai/latest/docs/interrupts/tool-approval), undated, from search snippets). Client tool results go back with `addToolResult()` ([Streaming](https://tanstack.com/ai/latest/docs/chat/streaming.md)).
- Clients can declare tools in the request's `tools` field (`clientTools`), so the server needs no static registry ([AG-UI compliance post](https://tanstack.com/blog/ag-ui-compliance), 2026-05-17).
- Other features: lazy tool discovery for any provider, Code Mode (the model writes TypeScript that runs in an isolate, with 7 drivers), and MCP client pools with type generation ([comparison page](https://tanstack.com/ai/latest/docs/comparison/vercel-ai-sdk.md)).

### 2.4 Agent loop, harness, subagents

- Since 1.0 there is a `harness` layer (experimental). `defineHarness({ name, adapter, systemPrompts, tools, middleware, subagents, agents, plugins, ... })` defines it; `createHarnessHost({ persistence })` and `host.open(harness, { threadId })` open a session; `session.send(text, { mode: 'steer' | 'followUp', busy: 'reject' })` sends to it.
  - A **steer** message joins the running turn before its next model call. A **followUp** runs after all current work. `await operation.receipt` resolves once the message is stored.
  - Events are standard AG-UI (`next.onEvent('TEXT_MESSAGE_CONTENT', ...)`).
  - Source: [Harness overview](https://tanstack.com/ai/latest/docs/harness/overview.md), undated, fetched 2026-12-22.
- Harness run modes: terminal (`runCli`), script (`-p`), HTTP (`--serve`), as an ACP agent (`--acp`), and as an MCP server (`--mcp`). Web apps use `createHarnessHandler` or `handleHarnessSocket`, and `useChat` works against a harness ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
- Plugins cover file tools, permissions, snapshots, todos, compaction, usage and project instructions. 1.0 also lists subagents, `decide()`, portable Agent Skills and computer use ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
- `codingAgents({ sandbox, agents: { claude_code: { adapter, description }, codex: {...} } })` gives a lead model "one tool per coding agent". Each agent keeps its session per harness thread, stored in plugin state, so it survives a host restart. Workspace modes: `'shared'` (one agent at a time) and `'per-agent'` (parallel). Plan mode maps to Claude Code `permissionMode: 'plan'` and Codex `sandboxMode: 'read-only'` ([Coding agents docs](https://tanstack.com/ai/latest/docs/harness/coding-agents), undated, fetched 2026-12-22).

### 2.5 Persistence and memory

- `@tanstack/ai-persistence` is added with `withPersistence(persistence)`.
  - Stores: `messages` (required), `runs` (status: running, interrupted, completed, failed, aborted) and `interrupts`.
  - `reconstructChat(persistence, request)` serves a stored thread, and `findActiveRun(threadId)` finds a live run.
  - The in-memory backend survives nothing. Production needs a database adapter.
  - Source: [Chat Persistence](https://tanstack.com/ai/latest/docs/persistence/chat-persistence), undated, fetched 2026-12-22.
- Listed backends: Postgres, MySQL, SQLite, MongoDB, Cloudflare D1, Redis, localStorage, IndexedDB, through Drizzle or Prisma. Memory integrations: Redis, mem0, Honcho, Hindsight ([homepage](https://tanstack.com/ai/latest)).
- Stores are validated by a conformance suite ([RC post](https://tanstack.com/blog/tanstack-ai-rc), 2026-08-21).
- Harness persistence: a `log` (transcript, inputs, runs, pending approvals, plugin state), plus `sessions` and `metadata`. Implement the `LogStore` contract to survive restarts ([Harness overview](https://tanstack.com/ai/latest/docs/harness/overview.md)).

### 2.6 Devtools and observability

- An isomorphic devtools panel built on TanStack Devtools shows server and client activity ([alpha post](https://tanstack.com/blog/tanstack-ai-alpha-your-ai-your-way), 2025-12-04).
- OpenTelemetry tracing middleware ([beta post](https://tanstack.com/blog/tanstack-ai-beta), 2026-06-09).
- `fakeText()` for tests with no network ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).

### 2.7 Framework and runtime support

- UI: React, Vue, Solid, Svelte, Preact, Angular, Octane, Remix, React Native, and vanilla JS ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0); [comparison](https://tanstack.com/ai/latest/docs/comparison/vercel-ai-sdk.md)).
- 1.0 removed the `*-ui` component packages. UI now comes from `createChatHook` in each framework's `/ui` entry ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
- Server: Node >=18 ([npm](https://registry.npmjs.org/@tanstack/ai/latest)), Cloudflare (Durable Objects as the log-first durability tier, [Durable Runs](https://tanstack.com/ai/latest/docs/sandbox/durable-runs)), and Bun (a Code Mode driver, [comparison](https://tanstack.com/ai/latest/docs/comparison/vercel-ai-sdk.md)).
- The alpha also announced PHP and Python servers ([alpha post](https://tanstack.com/blog/tanstack-ai-alpha-your-ai-your-way)). I found no later status for them.
- I found no explicit runtime matrix page.

---

## 3. Comparison with the Vercel AI SDK and the OpenAI Agents SDK

**Vercel AI SDK, current state**

- AI SDK 7 shipped 2026-06-25 ([Vercel blog](https://vercel.com/blog/ai-sdk-7), 2026-06-25). 7.1 followed ([Vercel blog](https://vercel.com/blog/ai-sdk-7-1), date not fetched).
- AI SDK 7 added `HarnessAgent` (experimental): "one API to run fully configured, established agent harnesses such as Claude Code, Codex, and Pi". It implements the SDK's `Agent` interface, so `useChat()` works with it.
- It also added `WorkflowAgent` / `@ai-sdk/workflow`: "durable, resumable agent execution that survives process restarts, deploys, interruptions, and delayed approvals."
- Other additions: a `SandboxSession` abstraction, typed tool context, and HMAC-signed approvals ([Vercel blog](https://vercel.com/blog/ai-sdk-7)).
- 7.1 added mid-run steering and more harness adapters (search snippet of [Vercel 7.1 post](https://vercel.com/blog/ai-sdk-7-1); not fetched directly).
- So **both libraries now wrap Claude Code and Codex**, and that overlaps directly with the reader's seam.

**TanStack's own comparison** (versus `ai@7.x`; a vendor's own claims) from [comparison page](https://tanstack.com/ai/latest/docs/comparison/vercel-ai-sdk.md), undated, fetched 2026-12-22:

- **Wire:** Vercel uses "Own UI Message Stream. AG-UI only through the external `@ag-ui/vercel-ai-sdk` bridge". TanStack uses "Native AG-UI, in both directions".
- **Resumable streams:** Vercel needs "Redis, the `resumable-stream` package, and routes you write". TanStack has them "Built in. `useChat` reconnects by itself".
- **Persistence:** Vercel leaves it to you (`saveChat`/`loadChat`). TanStack has `withPersistence` middleware.
- **Tools:** Vercel has `tool()` on the server and client tools via `onToolCall`. TanStack has one `toolDefinition()` with `.server()`/`.client()`. TanStack also adds batched approvals and generic interrupts.
- **Durable runs:** Vercel uses its "Workflow SDK on Vercel". TanStack has "Detach, journal, takeover, reaper on any sandbox".
- **Coding agents:** Vercel's is "Experimental, centered on Vercel Sandbox". TanStack covers "Several agents on many sandbox types".
- **Where Vercel leads:** provider breadth (about 38 first-party packages), far bigger adoption, and a stable major line since well before TanStack's 1.0. Vercel's own counter-comparison is at [vercel.com/kb/guide/vercel-ai-sdk-vs-tanstack-ai](https://vercel.com/kb/guide/vercel-ai-sdk-vs-tanstack-ai); search snippets date it September 2026 and it was not fetched.
- **Migration bridge:** `@tanstack/ai-vercel-compat` 0.1.1 is "A stop gap for porting from the Vercel AI SDK one side at a time". It serves AI SDK `useChat` from `chat()`, or calls an AI SDK route from TanStack `useChat`, over the AI SDK UI message stream. Peers: `ai` ^7.0.0 ([npm](https://registry.npmjs.org/@tanstack/ai-vercel-compat/latest), fetched 2026-12-22; [GitHub releases](https://github.com/TanStack/ai/releases), 2026-11-20).

**OpenAI Agents SDK (JS)**

- `@openai/agents` 0.24.0 is the latest, still pre-1.0. Python `openai-agents` 0.28.0 shipped 2026-12-18 (search snippets of [npm](https://www.npmjs.com/package/@openai/agents) and [MarkTechPost](https://www.marktechpost.com/2026/12/20/best-ai-agent-frameworks/), 2026-12-20; not directly verified).
- Approval model: `needsApproval` (boolean or async function) on a tool. The run pauses with `result.interruptions`. You call `state.approve()`/`state.reject()` and re-run with the state.
- `RunState` serializes with `toString()` and restores with `RunState.fromString(agent, s)`, so approvals can wait across processes. The docs warn: "`fromString()` does not authenticate the snapshot."
- Sessions (`MemorySession`, `OpenAIConversationsSession`) carry memory. Its streaming has its own event classes (`RunItemStreamEvent`, `RunRawModelStreamEvent`, `RunAgentUpdatedStreamEvent`), not AG-UI.
- Source: [OpenAI Agents JS human-in-the-loop guide](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/) (undated, fetched 2026-12-22).

**What is unique to TanStack AI**

- Native AG-UI on the wire.
- One tool definition for server and client.
- Per-model types.
- Built-in resumable streams and persistence middleware.
- Sandbox-agnostic coding-agent adapters plus a generic ACP bridge.
- Durable sandboxed runs (journal, takeover, reaper, fencing tickets).
- A steer/followUp harness session API.
- Many transports, including a custom `subscribe`/`send`.

**What is missing or weaker**

- The harness is 0.x and experimental.
- Durability out of the box is in-memory, so production needs your own stores and locks.
- "in-memory child-agent waits do not resume across hosts" ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
- OpenCode and ACP adapters have no journal, so durable runs don't apply to them ([Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses)).
- ACP coverage omits `fs/*` and `terminal/*`, multimodal prompts, and the `usage_update`, `available_commands_update` and `current_mode_update` updates ([ACP-Compatible](https://tanstack.com/ai/latest/docs/adapters/acp-compatible)).
- Docs are thin in places: the stream-events page doesn't list `TOOL_CALL_RESULT` or `STATE_*`, and the interrupt wire shape is not spelled out.
- Much smaller ecosystem than the Vercel AI SDK.

---

## 4. Server-side agents, durable runs, resumable streams, sandboxes

These all exist now. The guess that there would be none is wrong.

- **Resumable chat streams:**
  - "Every chunk is written to a log before it is delivered" ([homepage](https://tanstack.com/ai/latest)).
  - Each event gets an opaque offset. On reconnect the client sends its last offset and the server replays from there.
  - Helpers come in pairs: `toServerSentEventsResponse`/`resumeServerSentEventsResponse` (likewise for HTTP and JSON).
  - Adapters: `memoryStream(request)` for development in one process, and `durableStream(request, options)` from `@tanstack/ai-durable-stream` for production. A custom `StreamDurability` interface (4 methods) supports Redis, Postgres and the like.
  - `useChat` reconnects automatically. Caveat: closing a WebSocket stops the run on the server.
  - Multi-tab attach-by-run-id is an "Advanced" topic that was not fetched.
  - Source: [Resumable Streams](https://tanstack.com/ai/latest/docs/resumable-streams/overview.md), undated, fetched 2026-12-22.
- **Durable runs (sandboxed coding agents):**
  - Turned on by `withSandbox(sandbox, { runs, durability })` plus a caller-supplied `runId`, otherwise `DurableRunIdRequiredError`.
  - **Detach:** a disconnect detaches and the agent keeps working. Stop and disconnect are distinguished out of band.
  - **Journal:** the agent's stdout goes to an append-only NDJSON file, `/tmp/tanstack-runs/<runId>.ndjson`. It has an end line derived from the run id so model output can't fake it.
  - **Takeover:** a GET route replays and adopts the run, possibly on another server.
  - **Reaper:** a sweeper finishes or kills abandoned runs.
  - **Fencing:** "a server must take a numbered ticket to drive a run".
  - **Durability tiers:** journal-only (as long as the sandbox lives) or log-first (Cloudflare Durable Objects).
  - Sources: [Durable Runs](https://tanstack.com/ai/latest/docs/sandbox/durable-runs); [Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses), both undated, fetched 2026-12-22.
- **Sandboxes:**
  - `localProcessSandbox`, `dockerSandbox`, `daytonaSandbox`, `vercelSandbox`, `sbxSandbox`, and Cloudflare. All implement one `SandboxHandle` contract ([blog](https://tanstack.com/blog/run-coding-agents-in-a-sandbox), 2026-06-30; [Sandboxes overview](https://tanstack.com/ai/latest/docs/sandbox/overview), undated).
  - The 1.0 post counts 11 sandbox providers.
  - Upstash Box documents a TanStack setup with `claude`, `codex` and `opencode` preinstalled ([Upstash docs](https://upstash.com/docs/box/guides/tanstack-setup), undated, from search snippet).
  - Features: `defineSandboxPolicy` (allow/ask/deny), secrets kept out of snapshots and logs, portable snapshots, and instance durability.
- **Host-owned threads:** "One host owns a thread at a time." "Give the host a store that survives restarts, and a turn that a crash or a deploy cut continues on the next host." Approvals and questions wait in the log and "Any server can take the answer, even after a restart" ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
- **Host login passthrough:** `authMode: 'host'` reuses `claude login` or `codex login`. `codexPlanLogin()` and `grokBuildPlanLogin()` sign in with a ChatGPT or SuperGrok plan. Docker and cloud sandboxes get a copy of the host login per run (`@tanstack/ai-sandbox/host-login`) ([GitHub releases](https://github.com/TanStack/ai/releases), 2026-11-20; [Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses)).

---

## 5. Adoption signals

- GitHub: 3,445 stars ([homepage](https://tanstack.com/ai/latest), fetched 2026-12-22) or "3.4k" with 464 forks ([GitHub](https://github.com/TanStack/ai), fetched 2026-12-22). 143 contributors credited and "three maintainers" ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)). Authors across posts: Alem Tuzlak, Jack Herrington, Tom Beckenham, Tanner Linsley.
- npm weekly downloads for 2026-12-15 to 2026-12-21 ([api.npmjs.org](https://api.npmjs.org/downloads/point/last-week/@tanstack/ai), fetched 2026-12-22):
  - `@tanstack/ai`: 5,609,277
  - `@tanstack/ai-react`: 4,854,604
  - For scale, Vercel's `ai`: 51,506,234
  - The homepage shows the same 5,609,277 figure and "9.8M total downloads". It's not clear how a library about one year old reaches 5.6M a week with 9.8M lifetime. Templates, bundled starters or CI may inflate the count. Treat it with caution.
- Sponsors on the AI page: Gold tier is Railway, Lovable, Cloudflare, Netlify and Vercel; Silver includes OpenRouter, WorkOS and Clerk ([homepage](https://tanstack.com/ai/latest)).
- Coverage:
  - The New Stack, "TanStack Adds Framework-Agnostic AI Toolkit" ([link](https://thenewstack.io/tanstack-adds-framework-agnostic-ai-toolkit/), returned 403, date not verified)
  - Third-party comparisons from Upstash (October 2026 per search snippet) and LogRocket
  - Vercel published its own "Vercel AI SDK vs TanStack AI" KB guide, which signals that Vercel sees it as a competitor
- Talks: no conference talks were verified in this pass.
- **Roadmap:**
  - 1.0: "take the harness to stable, add more providers and sandboxes" ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0)).
  - RC: parallel agents, "recurring scheduled agent jobs", coordinated workflows, and community durability and sandbox providers ([RC post](https://tanstack.com/blog/tanstack-ai-rc), 2026-08-21).

## 6. License and maintenance

- MIT ([npm](https://registry.npmjs.org/@tanstack/ai/latest); [GitHub](https://github.com/TanStack/ai)). The Vercel AI SDK is Apache 2.0 ([comparison](https://tanstack.com/ai/latest/docs/comparison/vercel-ai-sdk.md)).
- Very active: last npm modification 2026-12-16 ([npm registry](https://registry.npmjs.org/@tanstack/ai)), 66 open PRs, and frequent minor releases.
- Funded by the TanStack sponsorship model. No company owns it.

---

## Facts most relevant to the reader's seam

1. **TanStack AI already wraps the same backends the seam wraps.** It has `claudeCodeText`, `codexText`, `opencodeText`, `grokBuildText`, and `acpCompatible` for any ACP agent. Each converts the agent's output into AG-UI chunks behind `chat()` ([Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses)). It is a direct peer of the AgentRuntime seam, not just an LLM-call library. Vercel AI SDK 7 `HarnessAgent` does the same ([Vercel](https://vercel.com/blog/ai-sdk-7)).
2. **Harness adapters must run inside a sandbox.** They declare `requires: [SandboxCapability]` and fail without `withSandbox(...)` ([Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses)). A `localProcessSandbox({ dir })` exists for the host's own folder ([Coding agents](https://tanstack.com/ai/latest/docs/harness/coding-agents)). Adopting them means adopting TanStack's sandbox and workspace model too.
3. **A custom adapter for a non-LLM backend is supported.** Extend `BaseTextAdapter` and implement `async *chatStream(options)`. It yields `RUN_STARTED`, then `TEXT_MESSAGE_*` and `TOOL_CALL_START`/`ARGS`/`END`, then `RUN_FINISHED`, and receives `messages`, `tools`, `threadId`, `runId` and `abortController` ([Community Adapters Guide](https://tanstack.com/ai/latest/docs/community-adapters/guide)). The docs do not say whether an adapter can report tool calls that the backend executed itself, without `chat()` running its own tool loop. The harness adapters must do this, but the mechanism isn't documented on the guide page. Read `@tanstack/ai-claude-code` source to confirm.
4. **Stream event vocabulary (AG-UI)**, mapped to the seam's events:
   - text deltas: `TEXT_MESSAGE_CONTENT`
   - tool calls: `TOOL_CALL_START`, `TOOL_CALL_ARGS`, `TOOL_CALL_END`
   - tool results: `TOOL_CALL_RESULT`
   - reasoning: `REASONING_*`
   - subagents: `SUBAGENT_STARTED`, `SUBAGENT_FINISHED`, `SUBAGENT_ERROR`
   - done: `RUN_FINISHED`; errors: `RUN_ERROR`
   - everything else: `CUSTOM` {name, value}
   - Sources: [Stream Events](https://tanstack.com/ai/latest/docs/chat/stream-events.md); [ACP-Compatible](https://tanstack.com/ai/latest/docs/adapters/acp-compatible).
   - Asks and permissions have **no first-class event**. Model-loop tools use the run's `interrupt` outcome plus `resume`. Coding-agent permission prompts in ACP interactive mode use a `sandbox.approval` activity row resolved with `respondToSandboxApproval(approvalId, granted)` "on the next run", plus a deprecated `approval-requested` CUSTOM event. The default is headless `bypassPermissions` ([ACP-Compatible](https://tanstack.com/ai/latest/docs/adapters/acp-compatible)). So a mid-turn permission ask that blocks a live coding agent is weaker than a seam with a native "ask" event.
5. **The run/thread model is per-request.** `threadId` is the conversation and `runId` is one send, from `RUN_STARTED` to `RUN_FINISHED`. Each POST carries the AG-UI `RunAgentInput` ([AG-UI compliance](https://tanstack.com/blog/ag-ui-compliance)). Several clients watching one live session isn't the primary model. A WebSocket transport serves "many runs", but closing it stops the server run ([Resumable Streams](https://tanstack.com/ai/latest/docs/resumable-streams/overview.md)).
6. **Session resume for coding agents goes through custom events.** The adapter emits `<name>.session-id` (for example `claude-code.session-id`). The client sends it back as `modelOptions.sessionId`, and a resumed session sends only the last user message ([ACP-Compatible](https://tanstack.com/ai/latest/docs/adapters/acp-compatible); [blog](https://tanstack.com/blog/run-coding-agents-in-a-sandbox)).
7. **Steer and follow-up exist only in the 0.x harness API:** `session.send(text, { mode: 'steer' | 'followUp' })` ([Harness overview](https://tanstack.com/ai/latest/docs/harness/overview.md)). The steer semantics are "before its next model call", which fits an LLM loop the harness owns. For an external CLI agent it depends on what that CLI supports.
8. **Durable runs are journal-based and limited.** Only `claudeCodeText`, `codexText` and `grokBuildText` journal stdout to NDJSON. OpenCode and ACP don't. Production needs durable stores and a distributed lock ([Harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses); [Durable Runs](https://tanstack.com/ai/latest/docs/sandbox/durable-runs)).
9. **Tool definition shape:** `toolDefinition({ name, description, inputSchema, outputSchema, needsApproval? }).server(fn) | .client(fn)`. Schemas can be any Standard Schema (Zod, ArkType, Valibot) or plain JSON Schema ([Tools](https://tanstack.com/ai/latest/docs/tools/tools)). The OpenAI Agents SDK uses the same `needsApproval` name ([OpenAI docs](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)).
10. **Client side:** `useChat({ connection, threadId })` accepts a custom `stream(() => AsyncIterable<StreamChunk>)` or a `subscribe`/`send` adapter for a persistent channel, and handles reconnection. The client can be fed by any server that emits AG-UI chunks, not only `chat()` ([Connection Adapters](https://tanstack.com/ai/latest/docs/chat/connection-adapters.md)). Making the client talk to an existing session stream needs a translation layer from the app's events to AG-UI. Events with no AG-UI equivalent (compaction, hooks, background tasks, permission asks) would travel as `CUSTOM`.
11. **Stability split:** the core (`chat()`, AG-UI stream, tools, clients) is 1.x stable. The harness is 0.x experimental. Sandbox packages are 1.x (`ai-sandbox` 1.7.3). Coding-agent adapters are 1.x (`ai-claude-code` 1.4.0) ([1.0 post](https://tanstack.com/blog/tanstack-ai-1-0); [npm](https://registry.npmjs.org/@tanstack/ai-claude-code/latest)). "A 1.0 client needs a 1.0 server": client and server upgrade in lockstep.
12. **Standards alignment:** AG-UI is used by more than 20 agent frameworks ([RC post](https://tanstack.com/blog/tanstack-ai-rc)) and `@tanstack/ai` depends on `@ag-ui/core` 1.0.0 ([npm](https://registry.npmjs.org/@tanstack/ai/latest)). Standardizing on the AG-UI event names is a lower-commitment option than adopting TanStack AI itself.

## Gaps and caveats

- I did not read the source code. Whether `BaseTextAdapter` can emit `TOOL_CALL_RESULT` for backend-executed tools while `chat()` skips its own loop is inferred from the harness adapters, not documented.
- The interrupt wire shape (`RUN_FINISHED` with an `outcome`) is not spelled out on the fetched pages.
- npm download figures look inflated relative to stars. Their cause was not investigated.
- OpenAI Agents SDK version numbers and the AI SDK 7.1 details come from search snippets, not fetched pages.
