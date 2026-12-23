---
title: 'Agent computers: our plan against the outside (TanStack AI, Vercel harnesses and Workflow, Cloudflare Agents, managed hosts), December 2026'
date: 2026-12-22
type: internal-architecture
status: agreed
agreement: 'agreed with DorkOS Code on 2026-12-22; the host half lives in the private cloud repo'
tags:
  [
    agent-computers,
    computer-side,
    space-computer-contract,
    cloud-agent-computers,
    tanstack-ai,
    vercel-ai-sdk,
    harnesses,
    durability,
  ]
---

# Agent computers: our plan against the outside, December 2026

**Asked by Dorian on 2026-12-22, through DorkOS Code:** read our plan for agent computers, look at what the outside offers today, say where we are right and wrong, and recommend a path. Research only. No code, no tickets, no Linear writes from this report.

**What was read.** Our side: `contributing/architecture-target.md`, ADRs `261124-150516`, `261124-194115`, `261125-113808`, `261207-140705` and their neighbours, the specs `space-computer-contract`, `computer-side-starts-alone`, `turns-survive-restarts`, `cloud-agent-computers`, `agent-computer-mvp`, the code on `origin/main` at `605cf1bc6a`, and the earlier research in `research/` (July 2026 sandbox files, October 2026 bootstrap and runtime files). Outside: the web, as of today, with dates. The notes this report rests on are in `research/20261222_agent-computers-review/`.

**What is not here.** Which hosting supplier a cloud agent computer runs on, and at what price, is a cloud-side decision. It is written up in the private cloud repo's research folder under the same date, and this report says only what the public app needs from any host.

## The main point

**Our plan is right where it matters, and it is missing one decision.** The two-sides design (a space side that decides, a sealed computer side that runs turns, one contract between them) is the same shape every serious vendor landed on this year. Nothing outside replaces our contract, our runtime seam, or our run record. **But our cloud spec never says what kind of machine a cloud agent computer runs on**, and the October research pointed at running our own fleet of containers on rented servers. That is the work to stop. Managed "persistent sandbox" hosts now sell exactly the box our spec describes: a Linux machine that keeps its disk, sleeps for cents a month, wakes in about a second, and is started and stopped by an API. The recommendation is: the cloud side picks one behind a small adapter; the public contract gets three small changes so that a sleeping computer is a normal state; and the spec drift found along the way gets fixed.

One question only Dorian can answer is at the end (two more, about supplier and money, are in the private file).

---

## 1. Our plan in one page

**What an agent computer is.** The computer side of DorkOS run alone, with no screen and no space data: runtimes, workspaces, terminals, the agent's browser, and a small record of its runs (ADR `261124-150516`; `architecture-target.md` §4). It is "sealed, with no account secrets" (ADR `261207-140705` rule 1). Its home (the DorkOS that holds the agent's rules, memory, schedules and chats) is a person's Mac or their DorkOS in the cloud. The computer always dials its home over one sealed WebSocket; nothing dials into a computer. The home decides anything that uses the space's authority; the computer checks only its own files and shell from a signed, read-only copy of the agent's rules that lives at most five minutes (ADR `261207-140706`, `specs/space-computer-contract/design-permission-gate.md`).

**Three kinds.** A machine you add yourself over SSH (attaches to your Mac), a sealed Linux VM on your own Mac (Lima, default off), and a cloud agent computer that DorkOS Cloud starts and stops (`specs/cloud-agent-computers/`). A cloud computer starts only for work, never for looking; stops when idle (600 s window, 6 h cap); runs on DorkOS credits only; one per person by default.

**What is built** (code on `main`, 2026-12-22):

| Piece                                                                                                | State                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Turn port, run record, follow-up outbox, capped recovery (step 5)                                    | Built, in-process. T1 to T19c landed except T17d.                                                             |
| The wire: hello and features, link and role, dial and redial, status and presence, reads, agent sync | Built (W1 to W8, W11), behind `remoteComputers.enabled`.                                                      |
| Tool calls over the wire, with the refusal table Security signed                                     | Home side built (W12). The computer-side client is not composed at startup.                                   |
| Records, run facts and asks over the wire                                                            | Home side built (W14). The computer's outbox exists but only tests run it.                                    |
| The sealed `agent-computer` role                                                                     | Built as the whole server with a dozen branches switched off. Nothing starts it: no image, script or command. |
| Tools port, one gate, computer wall (step 6)                                                         | C1 to C11, C13, C14, C18 landed.                                                                              |
| Cloud contract (`packages/cloud-api`): create, start, stop, link code, assignment, busy report       | Contract merged (Z1). No app code calls it.                                                                   |

**What is left.** Turns over the wire (W15 to W17), the rules copy (W10), `kit.call` (W13), one runner at a time (W18), the computer entry that boots alone (C23), adding a machine (W23, W24), the local VM onto the contract (W22), and every cloud step after Z1 (the starter, boot checks, image, DorkBot, credits). Roadmap order: 5 → 6 → 8 → 14. Item 14 needs item 8, which is "Building".

**Drift found while reading.** The guides lag the code: `architecture-target.md` §2, `system-architecture.md` and ROADMAP item 8 still say tool calls and records over the wire are not built; they merged 2026-12-13 to 12-17. The specs disagree in 22 places (listed in `our-specs.md` §7). Three matter: whether OpenCode continues a cut turn (step 5 and the code say yes; the cloud spec says no, and is wrong); who may hold a sign-in on a computer (the local VM says vendor login only; the cloud spec says credits only; the contract says "its own"); and "no account secrets" is never defined.

---

## 2. What the outside offers, plainly

Verdicts on the libraries and platforms that touch our seam. Sources, with dates, in the notes folder.

**Vercel AI SDK 7, HarnessAgent, durable-harness, Workflow SDK.** AI SDK 7 (2026-06-25) added `HarnessAgent`: one API over Claude Code, Codex, OpenCode, Pi and more, and v2 (2026-12-16) made turns survive crashes on a "World" store. That overlaps our `AgentRuntime` seam and step 5 directly. But Claude Code and Codex **run only inside Vercel's hosted sandbox even when you self-host**, and OpenCode's tools never touch the host's disk. The Workflow SDK is open source and portable, but its Postgres store is a reference build with no auth or encryption, and its semantics (replay, steps retried three times by default) differ from our rule that an effect with an unknown outcome is never run twice. All harness pieces are 0.0.x and experimental. The AI SDK's UI stream is plain SSE with typed parts, including tool-approval request and response; usable, but our durable session stream already carries more.

**TanStack AI 1.15** (1.0 on 2026-10-22; our October note calling it 0.x is stale). Core is stable and MIT; the harness is 0.x. It wraps Claude Code, Codex, OpenCode and any Agent Client Protocol agent, but only inside its own sandbox layer. Native AG-UI events; permission asks have no first-class event (a run ends with an "interrupt" and resumes on the next request); one request is one run. Our durable session stream has about fifty event types, replay by sequence number and many watchers per chat, which TanStack's model does not. Verdict unchanged from October: nothing for the core. One idea worth keeping: an ACP adapter is a cheap way to add many coding agents behind one runtime later.

**Cloudflare Agents SDK and Durable Objects.** The per-agent shape is one Durable Object (address, state, schedules, hibernating WebSockets at near-zero idle cost) owning one container. It is the closest outside analogue to "space side plus computer side". But the Durable Object code is Cloudflare-specific and would be a second home implementation, and the container half does not keep its disk across a stop. Reference, not a dependency.

**Managed persistent-sandbox hosts** (several vendors; compared in the private file). In 2026 they converged on one shape: a Linux microVM per agent that keeps its disk, sleeps with memory, wakes on a request or an API start, takes a per-tenant token and a spend limit, and keeps API keys outside the box behind a gateway. That shape is our cloud spec's H1 to H9 almost line for line. The differences between vendors are region, compliance, idle price and maturity, which is what the private file weighs.

**Anthropic's and OpenAI's own cloud sessions** run only their own agent and cannot host our Node process. Good reference for pause-on-idle and environment caching, nothing more.

---

## 3. Where we are right, where we are weak, where outside saves work

### Right

1. **The split and the trust rule.** Space side decides, sealed computer runs, nothing dials in, no secrets in the box, keys injected from outside. Every vendor's gateway, host-side key injection and "sentinel value" scheme does the same. Our version adds what none of them have: a signed rules copy with a short life, and a refusal table Security signed.
2. **The contract names no host.** The only provider in any spec is "the hosted service" through `packages/cloud-api`. That keeps the public app whole without the private repo, and makes the host a swappable choice on the cloud side. Keep it that way: no host SDK ever enters the public repo.
3. **Our run record and outbox beat the vendor copies.** Vercel's durable-harness and HarnessAgent v2 are 0.0.x, lock Claude Code into a hosted sandbox, and retry by default. Ours is built, in-process, with "never run an unknown-outcome effect twice". Keep ours.
4. **Not adopting a harness library.** Both TanStack AI and Vercel's HarnessAgent force agents into their sandbox and workspace model. That breaks local first and a Mac as the default computer. Our seam stays.
5. **Start for work, stop when idle, honest "asleep" state** (cloud spec H1, H2, H8). This matches how managed sandbox hosts bill, so the economics line up with the spec as written.

### Weak

1. **No host decision, and the only written candidate is the most work.** The October research (`20261006_agent-linux-desktop.md`) made a self-run container fleet on rented servers the reference design for the cloud. Managed hosts now do the whole lifecycle the cloud spec describes. Running our own fleet is a large operations project for no product gain. The decision belongs to the cloud side and is made there.
2. **A stop ends a turn.** Cloud spec §5: a stop sends SIGINT, live runs end `shutdown`, and OpenCode "declares `continuesInterruptedTurn: false`" so nothing continues (that last fact contradicts step 5 and the code). On a host that suspends with memory, the idle stop and the 6 h cap can be a sleep: the runtime process is still alive on wake, the WebSocket redials, the outbox flushes. The contract should let a computer be asleep with a held run, not force `shutdown`.
3. **"No account secrets" is undefined**, while rule 2 of the same ADR puts the runtimes' sign-ins on the computer. The specs then disagree on sign-ins (local VM: vendor login only; cloud: credits only; contract: "its own"). We have to pick words.
4. **The keep-awake question is answered but not connected.** The busy report (`PUT /v1/agent-computers/self/activity`, 600 s) is exactly the signal a host's keep-awake lease needs. The spec should say the hosted side holds the host's lease while busy, because on some hosts a running service does not keep the box awake and our computer side only dials out.
5. **One computer per person or per agent** is still open across files. Managed hosts make a per-agent box nearly free while asleep, which weakens the cost reason for sharing one box. Not urgent; note it.
6. **Doc drift.** Three guides and the roadmap say less is built than is. The demo-claim gate still files cloud computers under the archived "Everything is a space" plan.

### Where an outside piece saves real work

| Work in our plan                                                                 | Outside piece that does it                                                | Where it lives                                        |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------- |
| Provision, start, stop, persistent disk, snapshots, per-tenant tokens, spend cap | A managed persistent-sandbox host's API                                   | Private cloud side, behind one host adapter           |
| The image (Z5): "the hosted side builds the image from what this repo publishes" | The host's custom images and a golden snapshot forked per computer        | Private cloud side                                    |
| Egress allow-list and keys that never enter the box (our dormant broker)         | The host's egress policy and credential gateway                           | Private cloud side; the Mac keeps its own broker plan |
| Turn survives an idle stop                                                       | Host suspend with memory instead of SIGINT                                | Small public contract change (§4, change C1)          |
| Nothing for the runtime seam, the stream, the run record, the gate               | TanStack AI, Vercel HarnessAgent, Workflow SDK, Cloudflare Agents SDK: no |                                                       |

Rules kept: one program, one release (no host code in the public app; the computer side is the same build on a cloud box, a Mac VM or an SSH machine); local first (the Mac stays the default computer and needs none of this); no member credentials on a shared host (the hosted service holds a host token for the box, never the member's keys; vendor sign-ins stay out of cloud boxes under H5); runtime SDKs stay in their adapter folders (unchanged).

---

## 4. Recommended path

Each change: what, why, cost (size, not dates), risk.

### A. Keep the contract, the build order and our own durability. Adopt no harness library.

- **What.** 5 → 6 → 8 → 14 stands. TanStack AI, Vercel HarnessAgent and durable-harness, the Workflow SDK, Cloudflare Agents SDK and `@cloudflare/computer` are not adopted for the core.
- **Why.** Each would replace built, tested code with a 0.x library that forces its own sandbox and loses our asks, marks, replay and gate. `research/20261012_a2a-and-tanstack-ai.md` gets one amendment line: 1.0 shipped, verdict unchanged.
- **Cost.** None.
- **Risk.** We keep maintaining our own seam. That is the product.

### B. The cloud side picks a managed host behind one adapter. A self-run fleet is not the plan.

- **What.** One host adapter on the private side (create, start, sleep or stop, delete, snapshot, token, spend limit, keep-awake); the supplier comparison, the pick, the pilot and its cost are in the private file. The public repo sees no host SDK and no supplier name.
- **Why.** The cloud spec's lifecycle maps one to one onto what managed hosts sell; a fleet of our own earns nothing a founder sees.
- **Cost.** Public repo: nothing beyond §C.
- **Risk.** Carried on the private side.

### C. Three small public contract changes (one `cloud-contract` issue, a follow-on to Z1)

1. **Asleep with a held run.** Amend cloud spec §5 and H3, and W17 of the contract spec before W17 is built: on a host that suspends with memory, the idle stop and the 6 h cap put a computer to sleep; its live runs are `held`, not ended `shutdown`. A sleep is a connection drop to the home, never a death: on wake the computer redials, sends status, flushes its outbox, and the home re-sends the rules copy. Add one status flag (`resumedAt`) so the home's lost-contact rule (W17) does not end runs that were only asleep. A real stop (delete, out of credits, image update) keeps today's SIGINT path. **Why:** turns stop dying for no reason, and we need no checkpoint or restore of our own. **Cost:** a spec edit now; W15 to W17 are not started, so no work in flight changes. **Risk:** the code half waits on one number from the cloud side's pilot: how each side's steady clock behaves after a resume (the rules copy's life is counted on them). The "asleep" state lands in the spec now; the code lands when that number is in.
2. **The busy report holds the host's keep-awake signal.** One sentence in cloud spec §5: while a computer reports `busy: true`, the hosted service keeps the host from sleeping it and renews that as long as busy holds; the 600 s idle window stays the hosted side's, as today. **Why:** on some hosts a running service does not keep the box awake, and our computer side only dials out. **Cost:** a sentence. **Risk:** none.
3. **Define "account secrets" and settle sign-ins.** Amend ADR `261207-140705` rule 1 with one sentence: "Account secrets are DorkOS account links, hosting supplier keys, member connection credentials and relay secrets. A runtime's own sign-in on a computer is execution state (rule 2)." Then in `specs/space-computer-contract/02-specification.md` §10: the local sealed VM keeps the vendor-login-only rule; a cloud computer runs on DorkOS credits only, with no sign-in (H5; decided by Dorian on 2026-12-22, §5); an added machine's sign-ins are its own. **Why:** three specs say three things today. **Cost:** small. **Risk:** none; it writes down what is already built.

### D. Fix the drift (docs only, one PR)

- `architecture-target.md` §2 table, `system-architecture.md` lines 75, 77, 312, and ROADMAP item 8: W11, W12 (home side) and W14 (home side) are built.
- Cloud spec §5 (line 222) says OpenCode declares `continuesInterruptedTurn: false`. The code on `main` says `true` (`services/runtimes/opencode/runtime-constants.ts:74`, flipped in T19b, #4792). The cloud spec is wrong: a cut OpenCode run on a cloud computer gets one continuation, which changes §5.4's chat lines.
- `specs/manifest.json`: `agent-computer-mvp` says `superseded`, its own files say `specified` and "merge pending"; name what superseded it (the local sealed computer under `space-computer-contract` §10).
- ROADMAP demo-claim gate: file cloud agent computers under item 14, not the archived plan.
- `research/20261012_a2a-and-tanstack-ai.md`: the one-line amendment from §A.
- **Cost:** small. **Risk:** none.

### E. Stop, or do not build

| Stop                                                                         | Why                                                                                                                                 |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| A self-run container fleet as the cloud host (October 2026 reference design) | Managed hosts now do it. Mark that section of `20261006_agent-linux-desktop.md` superseded for the cloud; the local VM part stands. |
| Our own checkpoint or restore of a turn on a cloud computer                  | Host suspend does it. Step 5's capped recovery covers real deaths.                                                                  |
| An egress broker of our own for cloud boxes                                  | Host egress policy and credential gateways cover the cloud box. Keep the Mac-side plan.                                             |
| A TanStack or Vercel harness as a runtime                                    | Forces its sandbox; loses asks and replay.                                                                                          |
| The July 2026 flip condition on a hosted sandbox as a workspace provider     | Answered: the computer side runs on the box; the box is a host, not a workspace provider. Close it.                                 |

### F. Later, cheap, not now

- **An ACP runtime adapter** under `services/runtimes/acp/`: one adapter, many coding agents (Gemini CLI, Cursor, Goose, Cline, Pi), through the Agent Client Protocol that TanStack and Vercel both bridge. Passes `runtimeConformance` like the others. Not before item 14.
- **Per-agent boxes** once asleep cost is measured. The cost reason for one shared box per person weakens on usage-billed hosts; the sign-in and folder-sharing reasons (H7) remain.

---

## 5. Question only a person can answer

**Vendor sign-ins on cloud computers.** Stay credits-only on OpenCode (and Doe after its spike) for good, or plan for Claude Code and Codex on the person's own API key, injected by the host's credential gateway so the key never enters the box? The first keeps the terms question closed; the second needs a vendor-terms read before any spec. My pick: credits-only now; revisit when a founder asks.

**Decided (Dorian, 2026-12-22, in #proj-architecture):** "let's run cloud computers on DorkOS credits only for now. We can revisit and add other providers in the future if need be." So cloud spec H5 stands as written, C3's rule for cloud computers reads credits only, and no key-injection path is specified.

Two more questions, on supplier region and compliance and on pilot money, are in the private file. Three across both, as asked.

---

## Sources

Our side: `contributing/architecture-target.md`; ADRs `261124-150515` to `261124-150519`, `261124-152801`, `261124-194115`, `261125-113808`, `261207-140705`; `specs/space-computer-contract/`, `specs/computer-side-starts-alone/`, `specs/turns-survive-restarts/`, `specs/cloud-agent-computers/`, `specs/agent-computer-mvp/`; `research/20260717_cloud-sandbox-workspace-provider.md`, `20260721_vercel-sandbox-agent-execution.md`, `20261006_agent-computer-bootstrap-and-vendor-logins.md`, `20261006_agent-linux-desktop.md`, `20261007_dorkos-runtime.md`, `20261012_a2a-and-tanstack-ai.md`, `20261124_architecture-direction-review.md`. Code read at `origin/main` `605cf1bc6a` (see `20261222_agent-computers-review/our-code.md` for every path and PR).

Outside (all fetched 2026-12-22; full lists with dates in the notes folder): Vercel, [AI SDK 7](https://vercel.com/changelog/ai-sdk-7) (2026-06-25), [AI SDK 7.1](https://vercel.com/blog/ai-sdk-7-1) (2026-12-03), [HarnessAgent v2](https://vercel.com/changelog/harnessagent-v2-durable-execution) (2026-12-16), [self-hosting harnesses](https://vercel.com/docs/agent-harnesses/self-hosting) (2026-11-12), [Workflow SDK 5](https://vercel.com/blog/workflow-sdk-5) (2026-11-12), [durable-harness](https://github.com/vercel-labs/durable-harness); TanStack, [1.0 post](https://tanstack.com/blog/tanstack-ai-1-0) (2026-10-23), [harnesses](https://tanstack.com/ai/latest/docs/sandbox/harnesses), [stream events](https://tanstack.com/ai/latest/docs/chat/stream-events.md), [npm `@tanstack/ai`](https://registry.npmjs.org/@tanstack/ai) (1.15.0, 2026-12-16); Cloudflare, [Agents API reference](https://developers.cloudflare.com/agents/api-reference/agents-api/) (2026-11-21), [Your agent needs a computer, not a container](https://blog.cloudflare.com/cloudflare-computer/) (2026-08-03); Anthropic, [Claude Code cloud environments](https://code.claude.com/docs/en/cloud-environments); OpenAI, [Codex cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environment).
