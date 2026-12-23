---
title: 'Vercel AI SDK 7, HarnessAgent, durable-harness, Workflow SDK and Fluid compute, as of 2026-12-22 (library and durability parts only; the hosting half is kept elsewhere)'
date: 2026-12-22
type: external-best-practices
status: active
tags:
  [
    vercel,
    vercel-sandbox,
    ai-sdk,
    harnessagent,
    workflow-sdk,
    durable-harness,
    fluid-compute,
    eve,
    daemons,
    agent-computers,
  ]
searches_performed: 12
sources_count: 45
---

# Vercel's agent-infrastructure stack, as of 2026-12-22

Method: web only (WebSearch + WebFetch), 2026-12-22. Vercel docs pages carry a `lastUpdated`
field; that date is given as "(updated YYYY-MM-DD)". Blog and changelog posts are given by
publication date. Secondary sources are marked as such. Anything marked "my calculation" or
"inference" is mine, not the source's.

## Summary

- **AI SDK is on v7** (7.0 on 2026-06-25, 7.1 on 2026-12-03). The headline for this reader is
  **`HarnessAgent`**: one API that drives Claude Code, Codex, OpenCode, Pi, fx and others, with
  AI SDK-shaped streams. **HarnessAgent v2** (2026-12-16) added durable turns on a Workflow "World".
  It is experimental.
- **Workflow SDK** (`"use workflow"` / `"use step"`) is open source and portable through "Worlds"
  (local files, Postgres, Vercel, community). Vercel Workflows (managed) went GA on 2026-04-16.
  Workflow SDK 5 shipped on 2026-11-12. There is no cap on run length or `sleep`.
- **durable-harness** (Vercel Labs, Apache-2.0, 0.0.x, ~2026-10-20/21) is close to the reader's
  "turns that survive restarts" plan, applied to coding-agent CLIs. But **Claude Code and Codex
  run only inside a Vercel Sandbox, even when self-hosted.** OpenCode and Pi run in the host
  process, but their file and shell tools run only on a virtual workspace or a Vercel Sandbox,
  "never on your server's disk."

---

## 2. Vercel AI SDK

### Versions and dates

- **AI SDK 6**: published 2025-12-22. It introduced the `Agent` abstraction with `ToolLoopAgent`
  as the default ("a production-ready implementation that handles the complete tool execution
  loop"), `needsApproval` on tools, stable MCP in `@ai-sdk/mcp` (HTTP transport, OAuth,
  resources, prompts, elicitation), DevTools and `rerank`.
  [AI SDK 6](https://vercel.com/blog/ai-sdk-6) (2025-12-22)
- **AI SDK 7**: published **2026-06-25**. It is ESM-only and needs Node 22 or later. It adds
  `WorkflowAgent` (`@ai-sdk/workflow`): "Execution state is persisted to durable storage between
  steps," so agents survive deploys, restarts and delayed approvals. It also adds `HarnessAgent`,
  telemetry through `registerTelemetry` / `@ai-sdk/otel`, `DirectChatTransport`, MCP protocol
  `2025-11-25` with `outputSchema`, `structuredContent` and MCP Apps, and a change that treats
  streams ending without a finish chunk as errors.
  [AI SDK 7 changelog](https://vercel.com/changelog/ai-sdk-7) (2026-06-25)
- **AI SDK 7.1**: published **2026-12-03**. It adds harness adapters (Cline, Cursor, fx, GitHub
  Copilot, Grok Build), mid-turn steering for Codex, provider-independent bash and web-fetch tools,
  steering and queued follow-ups, a WebSocket transport for `useChat`, code mode and tool search,
  tool-call concurrency limits, stream retries, `WorkflowAgent.generate()`, and one OTel trace per
  durable run. [AI SDK 7.1](https://vercel.com/blog/ai-sdk-7-1) (2026-12-03)

### Core API

- `generateText` and `streamText` remain the core functions. The docs describe Core as "a unified
  API for generating text, structured objects, tool calls, and building agents with LLMs."
  [AI SDK intro](https://ai-sdk.dev/docs/introduction) (undated, fetched 2026-12-22)
- Tool shape: `tool({ description?, inputSchema, execute? })`. Schemas can be Zod v3/v4, Valibot
  (`valibotSchema`), Standard JSON Schema, or raw `jsonSchema()`. `dynamicTool` covers tools whose
  types are unknown at build time, such as MCP tools.
  [Tools](https://ai-sdk.dev/docs/foundations/tools) (undated, fetched 2026-12-22).
  `needsApproval`, strict mode, `toModelOutput` and input examples come from
  [AI SDK 6](https://vercel.com/blog/ai-sdk-6) (2025-12-22).

### UI message stream protocol

Source: [Stream protocol](https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol) (undated, fetched 2026-12-22).

- The transport is SSE. A custom backend must send the header `x-vercel-ai-ui-message-stream: v1`.
  The stream ends with `data: [DONE]`.
- Part types:
  - Lifecycle: `start`, `start-step`, `finish-step`, `reset-step`, `finish`, `message-metadata`, `abort`, `error`.
  - Text: `text-start`, `text-delta`, `text-end`. Reasoning: `reasoning-start`, `-delta`, `-end`, `reasoning-file`.
  - Sources and files: `source-url`, `source-document`, `file`. Custom: `custom` and `data-*`.
  - Tools: `tool-input-start`, `-delta`, `-available`, `tool-output-available`, `tool-output-denied`,
    **`tool-approval-request` / `tool-approval-response`**, and experimental `steering-message`.

### Resumable streams

- The `resumable-stream` package with Redis. `useChat({ resume })` makes a GET request to
  `/api/chat/[id]/stream` on mount. The app must store messages and `activeStreamId`.
  `stop()` "only closes the current HTTP connection." Real cancellation needs its own stop endpoint.
  [Resume streams](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams) (undated, fetched 2026-12-22)

### HarnessAgent: the part closest to the reader's runtime seam

- Announced 2026-06-12 on canary as part of AI SDK 7: one API to "switch the harness the same
  way" you switch models. `generate()` and `stream()` return AI SDK-compatible results, so
  `useChat` works unchanged. "Every harness runs the agent in a sandboxed workspace." "Harness
  packages are experimental."
  [Program agent harnesses with AI SDK](https://vercel.com/changelog/program-agent-harnesses-with-ai-sdk) (2026-06-12; update note 2026-12-17)
- A harness is "a complete agent runtime, such as Claude Code, Codex, or Pi." It "can own workspace
  access, built-in tools, native session state, compaction, permission flows." The parts are an
  adapter, a **World** (`@workflow/world-local` or `@workflow/world-vercel`), a sandbox provider
  (`@ai-sdk/sandbox-vercel`), and a session.
  [AI SDK Harnesses](https://ai-sdk.dev/docs/ai-sdk-harnesses) (undated, fetched 2026-12-22)
- Adapters on the `HarnessV2` spec:

  | Adapter     | Package                       | Runs in      |
  | ----------- | ----------------------------- | ------------ |
  | Claude Code | `@ai-sdk/harness-claude-code` | Sandbox CLI  |
  | Codex       | `@ai-sdk/harness-codex`       | Sandbox CLI  |
  | Pi          | `@ai-sdk/harness-pi`          | Host process |
  | OpenCode    | `@ai-sdk/harness-opencode`    | Host process |

  All four are durable and support steering. Claude Code and Codex also support structured output.
  [Harness adapters](https://ai-sdk.dev/docs/ai-sdk-harnesses/harness-adapters) (undated, fetched 2026-12-22)

- API: `createSession({ sessionId, sandboxId, runId })`, `generate`, `stream`, `prompt` (queue),
  `steer`, `pause`, `continue`, `cancel`, `withdraw`, `sendToolApprovalResponses`,
  `sendToolResults`, `drive` (background), `readStream` (attach from any process),
  `exportCheckpoint`. "A session handle is just three serializable strings." Without a `world`,
  `InMemoryWorld` lasts only for the process lifetime.
  [HarnessAgent](https://ai-sdk.dev/docs/ai-sdk-harnesses/harness-agent) (undated, fetched 2026-12-22)
- **HarnessAgent v2 (2026-12-16)**: "runs can recover from crashes and transient errors, and
  sessions can continue across processes." You enable it with a stable `id` plus a `world`. It
  uses "the lightweight `World` specification, not the full Workflow SDK," with Vercel, local and
  Postgres Worlds. Adapters: Claude Code, Codex, fx, OpenCode, Pi, plus an AI SDK harness built on
  `ToolLoopAgent`. v1 sessions cannot resume on v2.
  [HarnessAgent v2 changelog](https://vercel.com/changelog/harnessagent-v2-durable-execution) (2026-12-16)
  - A third-party test killed the process with `kill -9` mid-step. Finished steps never re-ran.
    The interrupted step re-ran on 5 of 6 models. Steer, cancel and pause worked from a second
    process. [Sulat](https://news.sulat.com/2026/12/17/ai-sdk-harnessagent/) (2026-12-17, secondary)
- Claude Code adapter auth can go through AI Gateway (`AI_GATEWAY_API_KEY` or OIDC), direct
  Anthropic (`ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`), or **Claude OAuth login**
  (`CLAUDE_CODE_OAUTH_JSON` or a local Claude Code login on the host). "The API key stays on the
  host": a sandbox proxy injects the credential into outbound requests. The adapter drives the CLI
  through `@anthropic-ai/claude-agent-sdk` in the host process, and the CLI runs in the sandbox. It
  "requires a network sandbox that supports request transformations"; `@ai-sdk/sandbox-vercel` is
  the only one shown.
  [Claude Code adapter](https://ai-sdk.dev/providers/ai-sdk-harnesses/claude-code) (undated, fetched 2026-12-22)
- E2B publishes `@e2b/ai-sdk-sandbox`, a counterpart to `@ai-sdk/sandbox-vercel`, so the sandbox
  interface accepts other providers. [E2B docs](https://docs.e2b.dev/agents/vercel-ai-sdk)
  (via search snippet only, not fetched). I found no documented local or no-sandbox provider for
  the Claude Code adapter.

### AI Gateway

- Model calls go through AI Gateway, "which adds no markup to provider prices." BYOK is supported.
  Budgets can cap spend.
  [Agent harnesses FAQ](https://vercel.com/docs/agent-harnesses) (updated 2026-12-12).
  Ship 2026 added budget controls, US-only inference and Zero Data Retention.
  [Ship 2026 recap](https://vercel.com/blog/vercel-ship-2026-recap) (2026-10-15)

---

## 3. Workflow SDK / Vercel Workflows (durable functions)

### What it is and status

- It is an open-source library with two directives. `"use workflow"` functions run in a
  sandboxed, deterministic environment ("does not have access to the Node.js runtime").
  `"use step"` functions have full Node and npm access, and their results are persisted for
  replay. Steps default to "a maximum of 3 retry attempts." Arguments are passed by value.
  [Workflows and steps](https://workflow-sdk.dev/docs/foundations/workflows-and-steps) (updated 2026-12-15)
- Beta began in October 2025 (secondary). Managed **Vercel Workflows went GA on 2026-04-16**:
  "Today, Vercel Workflows is generally available," and "Workflow SDK is open source."
  [A new programming model for durable execution](https://vercel.com/blog/a-new-programming-model-for-durable-execution) (2026-04-16)
- **Workflow SDK 5** (2026-11-12) adds end-to-end payload encryption, regional runs, in-flight
  cancellation with `AbortController`, run attributes, a rewritten engine aimed at agent loops
  ("1.6× to 25×", vendor benchmark) and WebSocket streams. A Python SDK is in beta.
  [Workflow SDK 5](https://vercel.com/blog/workflow-sdk-5) (2026-11-12). The docs site moved from
  useworkflow.dev to workflow-sdk.dev (308 redirect observed 2026-12-22).

### How durability works

- Event sourcing: "The current state of any entity is reconstructed by replaying its events from
  the beginning." Steps emit `step_created`, `step_started` and `step_completed`/`step_failed`
  (plus `step_retrying`). Replay slows as the log grows. The QuickJS runtime with snapshots resumes
  from a snapshot instead of replaying everything. A divergence can end the run with
  `CORRUPTED_EVENT_LOG`. "A step the function did not await never fails the run."
  [Event sourcing](https://workflow-sdk.dev/docs/how-it-works/event-sourcing) (updated 2026-12-15)
- Steps can run more than once (at-least-once). Duplicate events are inert once the first outcome
  is recorded (same source; idempotency is the user's job).

### Waking a run: sleep, hooks, webhooks

- `sleep()` writes `wait_created` / `wait_completed`. There is no limit on `sleep` duration or run
  duration. "While a workflow sleeps or waits for a hook, it doesn't invoke functions or use
  compute, even if the wait lasts months."
  [Workflows pricing](https://vercel.com/docs/workflows/pricing) (updated 2026-12-15)
- `createHook()` inside a workflow plus `resumeHook(token, payload)` from any route. `createWebhook()`
  exposes `webhook.url` and returns 202. `defineHook()` adds Standard Schema validation. "A token
  identifies the hook. It does not authenticate the sender." Generated tokens come from a seeded
  RNG, so "treat a generated token like an unlisted link." Timeouts work by racing against
  `sleep("1d")`. [Hooks](https://workflow-sdk.dev/docs/foundations/hooks) (updated 2026-12-15)

### Where it runs (Worlds)

- A World supplies the event log, the queue and stream transport. The **Local World** stores data
  in `.workflow-data/` (development). The **Vercel World** is zero-config on Vercel. The
  **Postgres World** is `@workflow/world-postgres`, selected with `WORKFLOW_TARGET_WORLD`.
  Community Worlds exist, and you can build your own.
  [Deploying](https://workflow-sdk.dev/docs/deploying) (updated 2026-12-15).
  Community Worlds exist or are in progress for MongoDB, Redis, Turso, Jazz Cloud and Cloudflare.
  [GA post](https://vercel.com/blog/a-new-programming-model-for-durable-execution) (2026-04-16)
- Postgres World caveat: "a reference implementation. It doesn't authenticate its routes or
  encrypt its data, and it isn't tuned for scale." Its queue worker "needs a long-lived process."
  [Self-hosting harnesses](https://vercel.com/docs/agent-harnesses/self-hosting) (updated 2026-11-12)

### Pricing and limits (managed Vercel Workflows)

Source: [Workflows pricing and limits](https://vercel.com/docs/workflows/pricing) (updated 2026-12-15).

- Events cost **$0.02 per 1K** (Hobby includes 50K per month). Data written $0.50/GB. Data retained
  $0.50/GB-month. Functions and Queues are billed separately. A step that succeeds first time is 3
  events, `sleep` is 2, and a hook is at least 2.
- Per run: **25,000 events on Node** (unlimited on QuickJS with snapshots, `workflow` ≥ 5.2.3).
  200 event creations per second. 50 MB payload. 2 GB entity storage. **240 s maximum replay**.
  Run duration and `sleep` have no limit. A single step's maximum runtime follows the Vercel
  Functions limit. Hook token up to 255 bytes. Replay slows past 2,000 events.

### Relation to AI SDK agents

- `DurableAgent` from `@workflow/ai/agent` appeared in the GA post (2026-04-16). AI SDK 7 then
  shipped `WorkflowAgent` (`@ai-sdk/workflow`) (2026-06-25). HarnessAgent v2 uses only the
  lighter World spec (2026-12-16). Sources: as cited above.
- eve sessions run as workflows on Vercel and bill as Workflow events.
  [Workflows pricing FAQ](https://vercel.com/docs/workflows/pricing) (updated 2026-12-15)

---

## 4. Fluid compute

Source: [Fluid compute](https://vercel.com/docs/fluid-compute) (updated 2026-11-19).

- One function instance serves many concurrent invocations (Node, Python). Other features:
  bytecode caching on Node 20+ (production only), `waitUntil` for background work, pre-warming,
  and error isolation. It has been the default for new projects since 2025-04-23.
- Duration: **Hobby 300 s maximum. Pro and Enterprise default to 300 s with an 800 s maximum
  (GA), and an 1800 s (30 min) extended maximum in beta** for specific runtimes, set per function.
  [Functions limits](https://vercel.com/docs/functions/limitations) (updated 2026-12-11). Memory is
  up to 4 GB / 2 vCPU on Pro. 1,024 file descriptors are shared across concurrent executions.
- Pricing (`iad1`): Active CPU **$0.128/hour**, provisioned memory **$0.0106/GB-hour** (half the
  Sandbox memory rate), invocations $0.60 per 1M. "If your code waits for I/O, Active CPU billing
  pauses but Provisioned Memory billing continues."
  [Functions pricing](https://vercel.com/docs/functions/usage-and-pricing) (updated 2026-12-16)
- For long agent turns: "For workloads that require unlimited execution time, use Vercel
  Workflows." [Fluid compute](https://vercel.com/docs/fluid-compute). Durable harness turns "can
  span multiple functions, but each model or tool call must finish within one function's maximum
  duration." [Agent harnesses](https://vercel.com/docs/agent-harnesses) (updated 2026-12-12).
  Fluid compute alone does not make a turn survive past 800 s or 1800 s.
- **Vercel Daemons** (public beta) run continuously from container images on Fluid compute. They
  **cannot accept inbound traffic**. Storage is ephemeral (no persistent storage in the beta). They
  restart with exponential backoff and get `SIGTERM` with a grace period of up to 3600 s. Memory
  is billed every hour while idle. [Daemons](https://vercel.com/docs/daemons) (updated 2026-12-15)

---

## 5. Vercel Agent and other agent pieces (with dates)

- **Vercel Agent** is in **public beta** on Pro and Enterprise. It offers dashboard and Slack chat,
  Code Review, Security Review, Investigations, installation PRs and flag cleanup. "It can use
  secure sandboxes to reproduce issues." [Vercel Agent](https://vercel.com/docs/agent) (updated 2026-12-08).
  Per search snippets, from 2026-06-30 billing is the provider rate plus a $0.25 per 1M token
  "Vercel Token Rate" (snippet of [pricing changelog](https://vercel.com/changelog/vercel-agent-has-updated-pricing); not fetched).
- **eve** is an open-source TypeScript agent framework ("Next.js for agents", secondary). It
  compiles to Functions + Workflows + AI Gateway and uses Sandbox, Blob memory, Connect and Agent
  Runs. Approval policies are `never`, `once`, `always` and `auto`. Subagents are supported. It can
  be self-hosted. [eve on Vercel](https://vercel.com/docs/frameworks/agents/eve) (updated 2026-12-16)
- **durable-harness** (Vercel Labs) runs Claude Code, Codex, OpenCode, Pi and fx durably on a
  Workflow World. "A crash anywhere resumes the turn from the log on another machine." It is
  Apache-2.0, "experimental: it's on `0.0.x`."
  [GitHub](https://github.com/vercel-labs/durable-harness) (fetched 2026-12-22). Launch date is
  ~2026-10-20/21 per the [X post](https://x.com/vercel/status/2112653833382027729) and
  [MarkTechPost](https://www.marktechpost.com/2026/10/21/vercel-durable-harness-crash-proof-coding-agents/) (secondary).
- **fx** is Vercel Labs' coding-agent harness and CLI, written in Zig and embeddable through
  `libfx`, with its own durability (search summary; [Vercel fx docs](https://vercel.com/docs/agent-harnesses/fx)).
- **Chat SDK** (`chat` plus `@chat-adapter/*`) covers Slack, Teams, Google Chat, Discord, GitHub,
  Linear and Telegram. It is open source and in public beta. `post()` accepts AI SDK streams.
  [Changelog](https://vercel.com/changelog/chat-sdk) (2026-02-23)
- **Skills**: the `npx skills add` CLI and the skills.sh directory, launched 2026-01-20.
  [Changelog](https://vercel.com/changelog/introducing-skills-the-open-agent-skills-ecosystem) (2026-01-20).
  The CLI supports Claude Code, Codex, OpenCode, Cursor "and 41 more" (README, via search).
- **agent-browser** is a native Rust CLI ("gives an AI agent a browser it can drive one command
  at a time") with snapshot refs (`@e1`) and Apache-2.0 license. It works with cloud browser
  providers (Browserbase, Browserless, Kernel and others). [GitHub](https://github.com/vercel-labs/agent-browser)
  (fetched 2026-12-22; no release date shown).
- **Ship 2026** (London 2026-06-17, NYC 2026-06-30 per secondary; recap posted 2026-10-15)
  announced:
  - the "Agent Stack" (models, durable execution, sandboxed compute, messaging)
  - eve memory and extensions
  - Vercel Connect GA (1,000+ connectors) and MCP Events in beta
  - Drives GA, Daemons in public beta, Services, Python GA
  - AI SDK 7 (announced in Berlin)
  - AI Gateway budgets, and Token Pass
    [Ship 2026 recap](https://vercel.com/blog/vercel-ship-2026-recap) (2026-10-15)
- **November–December 2026 items**:
  - Workflow SDK 5 (11-12)
  - AI SDK 7.1 with new harness adapters (12-03)
  - Sandbox managed AI Gateway credentials (SDK 5.3.0, 12-10)
  - Sandbox experimental managed GitHub credentials (5.4.0, 12-16)
  - HarnessAgent v2 durable execution (12-16)
  - screen-relay desktop streaming and an Android 16 image (December, search summary only;
    [Releasebot](https://releasebot.io/updates/vercel/sandbox))

  I found nothing about a Next.js Conf 2026 announcement.

---

## 6. Self-hosting and lock-in

| Piece                                         | Runs anywhere?                                                                                                                                                                                                                       | Evidence                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sandbox                                       | **No.** Hosted API only. The SDK works from any Node process with `VERCEL_TOKEN` + team + project.                                                                                                                                   | [Auth](https://vercel.com/docs/sandbox/concepts/authentication) (2026-12-09)                                                                            |
| AI SDK core and UI                            | Yes (library). AI SDK 7 needs Node ≥ 22 and is ESM-only.                                                                                                                                                                             | [AI SDK 7](https://vercel.com/changelog/ai-sdk-7) (2026-06-25)                                                                                          |
| HarnessAgent                                  | The library runs anywhere. Durable mode needs a World (local, Postgres or Vercel). **Claude Code and Codex adapters need a network sandbox with request transforms; only Vercel's is documented.**                                   | [Adapters](https://ai-sdk.dev/docs/ai-sdk-harnesses/harness-adapters); [Claude Code adapter](https://ai-sdk.dev/providers/ai-sdk-harnesses/claude-code) |
| Workflow SDK                                  | Yes, through Worlds. Postgres is a reference implementation only.                                                                                                                                                                    | [Deploying](https://workflow-sdk.dev/docs/deploying) (2026-12-15)                                                                                       |
| durable-harness                               | Driver and log self-hostable (Postgres World). **"Claude Code and Codex run only in a Vercel Sandbox, on your own server too."** OpenCode tools "work only on a virtual workspace or a Vercel Sandbox, never on your server's disk." | [Self-hosting](https://vercel.com/docs/agent-harnesses/self-hosting) (2026-11-12)                                                                       |
| eve                                           | Self-hosting guide exists.                                                                                                                                                                                                           | [eve](https://vercel.com/docs/frameworks/agents/eve) (2026-12-16)                                                                                       |
| Fluid compute, Daemons, Vercel Agent, Connect | Vercel only.                                                                                                                                                                                                                         | docs above                                                                                                                                              |

Why Claude Code is sandbox-only: Claude Code "isn't built to be safe for multiple tenants: it's a
command-line tool for one user, it keeps its state on disk, and its built-in tools run commands
and change files on the machine it runs on."
[Claude Code on Vercel](https://vercel.com/docs/agent-harnesses/claude-code) (updated 2026-12-03)

---

## Research gaps and contradictions

- **AI SDK 7 date**: the changelog says 2026-06-25. Third parties say 06-25 or 06-26. HarnessAgent
  first appeared on canary on 06-12.
- **Ship 2026 recap date** (2026-10-15) is later than the London and NYC events (June). The recap
  appears to cover a series that included Berlin. I did not resolve this.
- **Workflow SDK 5 GA**: the 2026-04-16 post now carries an update saying SDK 5 is GA. The SDK 5
  post (2026-11-12) does not state a stage.
- **Sandbox `persistent: "processes"`** is known only from a third-party release aggregator.
- Not verified:
  - the npm `ai` latest version (npm returned 403)
  - the AI SDK provider list
  - the Workflow SDK framework integrations (which bundlers and frameworks the directives support)
  - the agent-browser current version
  - whether Anthropic's terms allow Claude subscription OAuth (`CLAUDE_CODE_OAUTH_JSON`) inside a
    third-party product. Not researched.

---

**Could Workflow or durable functions replace the run record, outbox and capped recovery?** 8. The Workflow SDK is open source and runs off-Vercel on a Local World (files, one server) or a
Postgres World. The Postgres World is a **reference implementation with no auth, no encryption,
not tuned for scale**, and needs a long-lived worker process. 9. Semantics are an event log plus replay. Steps are at-least-once with **3 retries by default**.
Workflow code must be deterministic and runs without Node APIs. Hooks (`resumeHook(token)`)
and webhooks wake a run, and tokens are not authentication. `sleep` has no cap and costs no
compute while waiting. 10. Managed limits: 25,000 events per run on Node, 240 s maximum replay, slowdown past 2,000
events, and each step bounded by the function's maximum duration (800 s GA, 1800 s beta).
$0.02 per 1K events. 11. **durable-harness and HarnessAgent v2 are already "turns that survive restarts" for Claude
Code, Codex and OpenCode**: - The session log holds the conversation, the turn in flight, and every model and tool call. - Recovery retries interrupted model calls. - Claude Code built-in tools "none runs again after a crash"; the model is told which calls
were interrupted. - "One server drives a session at a time." - Reconnect uses a cursor, and a `restart` event marks a resumed reply. - Both are **0.0.x / experimental**. - **Claude Code and Codex must run in a Vercel Sandbox even when self-hosted.** - Tools from OpenCode and Pi never touch the host disk. This conflicts with an agent computer
that holds working files locally.

**Does the AI SDK stream or agent loop fit the runtime seam?** 12. `HarnessAgent` is a direct analog of a multi-runtime seam. It covers Claude Code, Codex,
OpenCode, Pi, fx, Cline, Cursor, Copilot and Grok Build (7.1). It offers `stream()`, `steer`,
`pause`, `cancel`, tool-approval responses, and `readStream` from any process. A session
handle is three strings (`sessionId`, `sandboxId`, `runId`). 13. The UI message stream is plain SSE (`x-vercel-ai-ui-message-stream: v1`, ends with `[DONE]`).
It has typed parts including `tool-approval-request` / `-response`, `data-*` and experimental
`steering-message`. It is a usable wire shape for turns whether or not the harness layer is
adopted. 14. AI SDK 7 requires **Node ≥ 22 and ESM-only**. The harness packages warn: "Expect breaking
changes between releases."
