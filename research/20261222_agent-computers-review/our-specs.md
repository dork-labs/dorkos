# Agent computers: what our own specs say (read 2026-12-22)

Read-only summary of the DorkOS specs about agent computers, the space-computer contract and the steps under it. Checkout: `research-agent-computers-review` (pinned at origin/main). Facts and quotes only; no recommendations.

## Legend

Short names used below, with the file each points at (all under `specs/`):

| Short                                          | File                                                                                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| SCC-I                                          | `space-computer-contract/01-ideation.md`                                                                                         |
| SCC                                            | `space-computer-contract/02-specification.md` (step 8, "W" steps)                                                                |
| GATE                                           | `space-computer-contract/design-permission-gate.md` (the gate note)                                                              |
| CSA-I / CSA                                    | `computer-side-starts-alone/01-ideation.md` / `02-specification.md` (step 6, "C" steps)                                          |
| TSR-I / TSR                                    | `turns-survive-restarts/01-ideation.md` / `02-specification.md` (step 5, "T" steps)                                              |
| MVP-I / MVP / MVP-T / MVP-J / MVP-IMPL / MVP-H | `agent-computer-mvp/01-ideation.md`, `02-specification.md`, `03-tasks.md`, `03-tasks.json`, `04-implementation.md`, `handoff.md` |
| CAC-I / CAC                                    | `cloud-agent-computers/01-ideation.md` / `02-specification.md` (item 14, "Z" steps)                                              |
| DAC                                            | `archive/everything-is-a-space/design-agent-computers.md` (ARCHIVED, superseded)                                                 |
| Y13-I / Y13                                    | `your-dorkos-on-the-web/01-ideation.md` / `02-specification.md` (item 13)                                                        |
| TEAM-I / TEAM                                  | `team-spaces-on-cloud/01-ideation.md` / `02-specification.md` (item 15)                                                          |
| CPR-T                                          | `computer-panel-resources/03-tasks.md`                                                                                           |
| MAN                                            | `specs/manifest.json`                                                                                                            |

"Home" in these specs = the DorkOS that holds an agent's space side (a person's Mac, or their DorkOS in the cloud, which code calls a "hub"). "Computer" = something that runs turns.

Roadmap item numbers the specs use: 5 turns survive restarts, 6 computer side starts alone, 7 own-process test, 8 the contract over the wire, 13 your DorkOS on the web, 14 cloud agent computers, 15 team spaces, 16 private space as a tenant on the space store.

---

## 1. Each spec: status, aim, key decisions, tickets

### 1.1 space-computer-contract (step 8)

**Status.**

- MAN:100-107: `"status": "specified"`, `"linearIssue": "DOR-5152"`. Folder `manifest.json`:6 says the same.
- SCC:10: "Specified; being built. W1 to W8 and W11 have landed (DOR-5163 tracks the rest)."
- Body also marks later pieces built: "As built (W12)" (SCC:427, the refusal table in `wire-table.ts`) and "Built (W14-3)" (SCC:499, asks). See §7 for the mismatch with the header.

**Aim (one paragraph).** Give DorkOS one contract between the space side (identity, rules, level, memory, schedules, connections, conversations; decides what an agent may do) and the computer side (runtimes, workspaces, terminals, browser, a small run record), so a home can run an agent's turns on another computer "through the same turn port it uses for its own, with the same shapes" (SCC:32). The computer "always dials" its home over the existing sealed relay channel; trust decisions stay on the home; nothing is lost or doubled across drops or restarts; "A Mac alone sees no change" (SCC:28). SCC-I:20 treats the computer as untrusted: "it runs agent code and packages, so it is treated as untrusted."

**Key decisions.**

- One channel, the existing one; protocol stays version 1; every new operation is a feature both sides must name (SCC:21, N4 at SCC:178).
- Eight normative invariants N1-N8 (SCC:173-182): one way to run a turn; the home owns queue, run record, gate and records; nothing lost or doubled; version skew safe; identity fails closed ("The pipe (SSH, the tunnel, the VM network) is for reach only: it proves nothing", SCC:179); one computer per agent at a time; a Mac alone sees no change; the hosted service appears only through `packages/cloud-api`.
- A computer is a record in a space (`space_computers`), with a home-minted `dork:host:` id; placement is a home record (`space_computer_agents`), "not a field in `.dork/agent.json`" (SCC:737).
- Role comes from the link code, "never from what the computer sends" (SCC:213).
- Adding a machine: "SSH first, the tunnel second" (SCC:27, :773-785).
- `computer-local` (the Lima VM) moves onto the same contract and its old OpenCode client + MCP bridge retire (SCC:751-765).
- A Mac home keeps itself awake while a computer it is home to has a live run (SCC:789; open question 8 pick at SCC:1108).

**Tickets named** (SCC:11, SCC-I:11, build table SCC:995-1018):

- DOR-5152 epic. DOR-5163 the wire operations ("tracks the rest", SCC:10). DOR-5164 the hello (W1). DOR-5165 the gate design note. DOR-5166 the gate across the wire (W10, W14). DOR-5167 `computer-local` on the contract (W22). DOR-5168 the computer record (W5). DOR-5169 adding a machine (W23 SSH, W24 tunnel). DOR-5170 a Mac as the home (W6).
- Also DOR-3367 (an agent on another computer sees only tools that can run for it, W12), DOR-2346 (lock ownership independent of transport, W8), DOR-2874 / DOR-2883 (one runner at a time, W18), DOR-5157 (W9 needs a new issue under it), DOR-5288 (in-flight cap per computer, W7), DOR-5290 (W11 PRs), DOR-5281 (browser tables' tie), DOR-5586 (what `dork:host:` names), DOR-4921 (folder names), DOR-5241 (hub key on protected list).
- Stated state: W1-W8 and W11 landed (SCC:10). W12 and W14-3 have "as built" paragraphs. Everything else (W9, W10, W13, W15-W24) has no built marker.

### 1.2 The gate note (design-permission-gate.md)

**Status.** GATE:3: "design note for ADR `261207-140706`; Security's questions answered by an independent security read, 2026-11-24 ... the operator's four questions answered, 2026-11-25". Tickets: DOR-5165 (this note), DOR-5166 (the build), epic DOR-5152. GATE:251: "To be amended by `02-specification.md` §17.3 ... Until a step lands, this note stands as written."

**Aim.** Answer how trust facts cross to a computer that is not the space side: "An agent's rules live in its space. A computer that runs the agent gets a read-only copy of those rules for each turn, signed by the space side" (GATE:9).

**Key decisions.**

- Line drawn "by authority, not by effect" (GATE:10, :53): anything using authority the space holds (a connection, a person's attention, another agent, a setting, a room post, a credential) is decided on the space side on every call; anything using only the computer's own files, processes, network is decided on the computer from the copy.
- Native shell/file checks run beside the runtime with no round trip; DorkOS tool calls cross as `tools.call` and are decided on the space side (GATE:11, :75).
- Level and marks come from the space side's run record; "the computer may only make a turn stricter" (GATE:12, :131-139).
- "The plain limit: a computer someone has taken over can ignore every local check ... What stops a compromised one is that it holds no space credentials" (GATE:15, :129).
- Option B chosen (signed copy + space-side decisions for authority), over A (round trip per check) and C (full trust) (GATE:190-198).
- Operator rulings 2026-11-25 (GATE:253-258): keep running under the copy until the lease ends on a drop; a lowered level reaches running turns "on a Mac too"; `TurnRules` on a Mac before any wire work; teammate-tier copy has the same shape.
- Preconditions before DOR-5166 (GATE:226-233): one gate (DOR-5183), the turn port (DOR-5157), tool server out of Claude Code (DOR-4926), `TurnRules` on a Mac, the hello (DOR-5164), every Must tested.

### 1.3 computer-side-starts-alone (step 6)

**Status.**

- MAN:84-91 and folder manifest: `"status": "specified"`, `"linearIssue": "DOR-5152"`.
- CSA:10: "Specified; being built. C1 to C10, C14 and C18 have landed, and C11 and C12 in part (DOR-5152 tracks the rest)."

**Aim.** Make the space/computer line real on a Mac, inside one process, with no wire. "When it is done, a computer entry boots with no space-side code, runs a turn against a stand-in for the space side, and stops" (CSA-I:22). Starting point: "Computer-side code imports space-side code 522 times" and the agent-computer role "is the whole server with a dozen branches switched off" (CSA-I:20).

**Key decisions.**

- A wall first: a side map (`apps/server/eslint-rules/sides.json`) and a `computer-wall` lint rule with a baseline that only falls (CSA:215-231).
- One tools port, `list(ctx)` / `call(ctx, tool, input, signal)`, one gate; the 39 hand-registered tools become capabilities (CSA:24, :267-328).
- Seams P1-P6 plus asks, turn-start input, computer tools kit, lease types, browser seat, read surfaces, test composition, pure moves; together they remove all 522 crossings (CSA:241-257).
- One `dork.db` stays; computer code never reads or writes a space table (CSA:553 ff.).
- Shared startup step functions, one `ServerRolePolicy`, and a second entry `apps/server/src/computer-entry.ts` that "serves only `/api/health` and the loopback listener's `/mcp` and `/agent-mcp`" (CSA:620).
- On a Mac the rules object is "unsigned and deeply frozen" (CSA:439).
- Claude Code keeps its in-process SDK server, made of glue calling the port (CSA:735, open question 1 pick).

**Tickets named.** DOR-5152 (epic), DOR-4926 (tool server out of Claude Code), DOR-5183 (one gate), DOR-5158 (the computer entry and its wall), DOR-4927 (role as a seam), DOR-4924, DOR-4925, DOR-5166 (CSA:11); per step: C1 DOR-5158, C7 DOR-5233, C8 DOR-5183, C9a DOR-5482, C9b DOR-5483, C10 DOR-5484, C11 DOR-5485, C12 DOR-4926, C15 DOR-4925, C16 "New (DOR-5166 precondition 4)", C20 DOR-4925, C21/C22 DOR-4927, C23 DOR-5158; others "New" (CSA build table, ~L675-700). C7's as-built names DOR-5233 (CSA:64). Stated state: see §3.

### 1.4 turns-survive-restarts (step 5)

**Status.**

- MAN:92-99 and folder manifest: `"status": "specified"`, `"linearIssue": "DOR-5153"`.
- TSR:10: "Specified; being built. T1 to T19c have landed, except T17d; T17d, T20 (DOR-5223), DOR-5621 and DOR-5622 are open (DOR-5153 tracks them)."

**Aim.** Restarts will happen, so "recovery is a permanent part of DorkOS, and it must not be a rewrite" (TSR-I:23). Three things land behind today's turn path: one turn port (space face + computer face, plain data), a run record (`turn_runs`) plus an outbox (`turn_effects`) written in the same transaction, and capped recovery (TSR:21-25). Goal: "A restart loses no accepted work" and "No effect whose outcome is unknown runs twice" (TSR:29-31).

**Key decisions** (TSR-I:40-49, TSR §12 at TSR:1294-1314):

- Run id is `dork:turn:<id>`; `dork:run:` stays the task run's.
- Run record is space-side data kept in the machine store for now, behind a store only `services/runs` touches.
- One leased worker and one new generic table `turn_effects`; it "holds references and never a person's or agent's words".
- Two named capabilities: `wakesForLostBackgroundWork` and `continuesInterruptedTurn` ("Claim only what works").
- Chain cap: at most 3 continuations per chain, no time window (TSR:1043).
- Words held until the runtime's first event (`delivered`); if the server dies between start and that event, "the words come back as a draft and are never replayed" (TSR-I:48).
- Rejected: making restarts rare as the answer (kept as spike DOR-5162), replay from event log, T3 Code's rewrite, a unified transcript store (TSR-I:27-31).

**Tickets named.** DOR-5153 epic; DOR-5157 turn port ("blocked by DOR-4928"), DOR-5159 run record, DOR-5160 outbox, DOR-5161 recovery; follow-on DOR-5162; feeds DOR-5163; places for DOR-5187, DOR-5190, DOR-5192 (TSR:11). Per-step ids in the proof files (§4 below). Child issues A-R (TSR:1257-1282).

### 1.5 agent-computer-mvp (the local Lima computer)

**Status (conflicting, see §7).**

- MAN:255-262: `"status": "superseded"`, `"linearIssue": "DOR-2748"`, title "Persistent local agent computer experiment". The folder has no `manifest.json`.
- MVP-I:5 frontmatter `status: validated`; MVP:5 `status: specified`; MVP:10 "Approved scope; implementation and acceptance pending."
- MVP-IMPL:5: "local implementation and candidate installed-package qualification complete; normal hooks/push, current-head independent review, protected merge and merged-package qualification pending." MVP-IMPL:65 and MVP-H:27 name PR #2845.
- MVP-J tasks 1.1, 1.2, 1.3, 2.1 carry no status field; each has `"issue": null`, `"parentIssue": null` (MVP-J:22-23, :39-40, :56-57, :75-76).
- SCC:69 and SCC:753 describe `computer-local` as built behind `computers.enabled`.

**Aim.** "One persistent Linux agent computer on an Apple Silicon Mac through a default-off experiment. OpenCode runs inside it. A person chats through the existing DorkOS session surface and watches or takes over the same desktop and browser" (MVP:16).

**Key decisions** (MVP-I:28-32, MVP:105-108):

- "Direct Linux VM, no container layer"; Lima/VZ chosen; Podman "Unnecessary for one dedicated VM; omit it"; the older Browser QEMU stack not reused wholesale (MVP-I:22-24).
- "One real OpenCode runtime inside the guest for this increment."
- "Real vendor-program login inside this guest; no shared sign-in drive or imported host credentials."
- "Guest-owned persistent disk, no host mounts, non-root agent, host/LAN denial. Host credentials never enter the guest environment."
- Bounded PNG framebuffer + typed input helper instead of VNC (MVP-IMPL:41).
- Takeover "freezes the agent runtime cgroup and fences input with a generation-bound lease. Stop retains the disk" (MVP-IMPL:18).

**Tickets.** DOR-2748 (MVP-I:36, MVP:116); related paused Browser DOR-2667, DOR-2672 and draft PR 2686 (MVP-I:18, :36).

### 1.6 cloud-agent-computers (item 14)

**Status.**

- MAN:44-51 and folder manifest: `"status": "specified"`, `"linearIssue": "DOR-2932"`.
- CAC:10: "Specified. Planning only; no code lands from this document."
- CAC:366: "Z1 has landed (DOR-5363, #4569)." No other Z step is marked built.

**Aim.** For "A person who has no computer of their own, or who wants agents that keep working while their Mac is off" (CAC-I:18): such an agent has its home in the person's DorkOS in the cloud and runs on a cloud agent computer that "speaks the same contract any other computer speaks" (CAC-I:18). The spec adds only what a hosted computer needs: "who starts it, when it may stop, how it links with nobody at the keyboard, what it boots, and how the first one is made" (CAC:50).

**Key decisions** (CAC:21-29, invariants H1-H9 at CAC:139-147):

- H1 "A computer starts for work, never for looking."
- H2 "Nothing is refused because a computer is stopped."
- H3 "The hosted service stops; the home never stops a computer under a run."
- H4 "One contract."
- H5 "A cloud computer holds nothing of the person's Mac and nothing of the home's ... It runs on DorkOS's own AI credits and nothing else."
- H6 "The home links its own computers, for its owner ... No person types a code."
- H7 "One computer for each person by default, and its agents share it" (one system user; agents can read each other's folders).
- H8 Honest states (asleep, never "away").
- H9 "The public app is whole without the private repo."

**Tickets named** (CAC:11, CAC:517): umbrella DOR-2932; DOR-2939 (A7), DOR-2940 (A8), DOR-2941 (A9), DOR-2942 (A10), DOR-2943 (A11), DOR-3067 (separate OS user), DOR-5363 (Z1, landed), DOR-2962 (Z14 browser spec), DOR-5465 (H2's sleeping-home `503`). New issues: Z0, Z1, Z16, and a design ticket "Spike: Doe on a cloud agent computer".

### 1.7 design-agent-computers (ARCHIVED)

**Status.** ARCHIVED and superseded. DAC:3: "**Superseded.** Live specs: your-dorkos-on-the-web (13), cloud-agent-computers (14), team-spaces-on-cloud (15), space-computer-contract (8), member-checks (12) ... Kept for history; nothing below is the current plan." Original status DAC:5: "proposed, waiting on agreement", 2026-10-18, tickets DOR-2939 (A7), DOR-2940 (A8). No entry in MAN.

**Aim (historical).** A cloud agent's identity and rules live on the person's DorkOS in the cloud; its work happens on a "sealed" cloud computer that calls in like a linked Mac; every DorkOS tool is sent back to the home (DAC:18-22).

**What still stands, per later specs.** SCC-I:35: "The operation set and the tool bridge come from ... §2 and §3, which stand. Its §5, the whole server in a sealed role, is replaced by the computer side alone." SCC §17.4 (SCC:1073-1079) amends §1 (placement not `worksOn` in `agent.json`), §2 (no idle close), §2 step 4, §2's op table, §3's hub-setup list. CAC §10 (CAC:396-442) gives each of its nine parts a verdict.

### 1.8 your-dorkos-on-the-web (item 13), agent-computer parts only

**Status.** MAN:52-59: `specified`, DOR-2932. Y13:10 "Specified. Planning only."

**What it says about agent computers.**

- Two ADRs reshape it: "your Mac is home" and "each agent has one home. An agent that runs on a cloud agent computer lives in your DorkOS in the cloud. The cloud never holds a copy of an agent that lives on your Mac" (Y13-I:22-23).
- Cloud agent computers' start, placement, DorkBot, credits and export are left to item 14; parent steps A7-A11 move there (Y13-I:63; Y13:47, :472-476).
- Where a cloud agent's chats live: "cloud home (list); its computer (transcripts)" (Y13:107).
- Two lists of computers: "The account's directory lists a person's homes ... Each home's own computer record (SCC §8) lists the agent computers attached to that home: space data" (Y13:197, R-Q1).
- A cloud home stays awake while "a cloud agent computer's link" is connected or "a start it asked for is outstanding" (Y13:354-355).
- Wake K2 case 4: a computer may ask the hosted service, with its instance key, to wake its account's cloud home "to deliver a notice or, for a cloud agent computer, to deliver facts it owes its home" (Y13:558, :585).
- X19 (Y13:663): `DirectoryAgent.worksOn` "is not written: the app reports no agents to the account directory (... K1)". See §7.

### 1.9 team-spaces-on-cloud (item 15), agent-computer parts only

**Status.** MAN:12-19: `specified`, DOR-2932 (steps DOR-2954 to DOR-2961, TEAM-I:11).

**What it says.** "Item 13 gives them their DorkOS in the cloud; item 14 gives their agents a cloud computer" (TEAM:28). A team space needs four things on top (TEAM:142-151), including "Each cloud computer is its owner's (item 14's H7). A team space links no computer. Item 8's column for 'a computer someone else linked' (its §5.3) stays unused by item 15" (TEAM:149). C9 (a space waking an asleep computer for a mention) is "Not built" (TEAM:60) and changes to "A space wakes a sleeping cloud home for a mention", never a Mac (TEAM:115, :157, :296). The ideation (TEAM-I:17-19) adds nothing about computers beyond pointing at items 12-14.

### 1.10 computer-panel-resources

**Status.** MAN:240-247: `"status": "implemented"`, `"linearIssue": "DOR-2916"`, title "Relevant panel resource tabs and computer PiP". Implementation note dated 2026-10-14, branch `codex/computer-panel-resources` (CPR 04-implementation:1-6).

**What it is.** A client-side UI change for the local agent computer viewer: "Critical path: 1.1 → 2.1 → 3.1" (CPR-T:5).

- Task 1.1: share the computer viewer across the right panel and a pinned picture-in-picture; one capture loop per transport/computer/generation; "Preserve the current 500 ms capture cadence; do not add streaming or server API changes"; observe sends no input; explicit Take over only; "Moving or closing a view must never call computer Stop" (CPR-T:13-15).
- Task 2.1: replace category rows with one header row of relevant concrete tabs plus a `+` menu (CPR-T:27-31).
- Task 3.1: verification and delivery; "No server API or inference-source change belongs in this delivery" (CPR-T:47).

---

## 2. The space-computer contract

### 2.1 The operations

The short list from SCC-I:22: "start a turn, stream it, stop it, answer an ask, call a DorkOS tool, sync an agent, report status." The full table is SCC §5 (SCC:311-337). Grouped:

**Channel frames (both ways).** `hello` / `welcome` or `refuse` / `finish` (handshake); `features` (home → agent computer, its feature list); `heartbeat`; `cancel { id }` (feature `call.cancel`).

**Home → computer requests.**

| Operation                     | What it carries / does                                                                                                                                                                                                          | Feature id(s)                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `agents.sync` put             | allow-listed manifest fields, identity files (`SOUL.md`, `NOPE.md`), package references by `contentHash`, `authorId`, `factsVersion`; answer gives `homePath`, `deskPath`, optionally `launch: { runtime }` (SCC:317, :455-457) | `agents.sync`, `agents.sync.facts`, optional `agents.sync.launch` |
| `agents.sync` remove          | agent leaves the computer                                                                                                                                                                                                       | `agents.sync`                                                     |
| `rules.put`                   | `{ runId, copy, signature }`, the signed rules copy before every start and on every change                                                                                                                                      | `rules.copy`                                                      |
| `rules.drop`                  | end of a copy                                                                                                                                                                                                                   | `rules.copy`                                                      |
| `turn.start`                  | the whole `TurnStartRequestSchema` plus step 6 carries and prompt facts; answer `TurnStartAnswerSchema`                                                                                                                         | `turn.start`, `turn.start.run`                                    |
| `turn.stop`                   | `{ runId, backgroundWorkId? }`, per-run stop, answers an `InterruptReceipt`                                                                                                                                                     | `turn.stop`                                                       |
| `turn.answer`                 | `{ runId, askId, inputDigest, response }`, agent computers only                                                                                                                                                                 | `turn.answer`                                                     |
| `sessions.end`                | `{ sessionIds }`                                                                                                                                                                                                                | `sessions.end`                                                    |
| `session.stream`              | turn stream with resume cursor                                                                                                                                                                                                  | `session.stream`                                                  |
| reads                         | `session.list/get/history/snapshot/tasks/etag/lastIds/readFrom/fork`, `sessions.watch`, `runtime.describe/models/subagents/commands/dependencies`, answered "in parts" (`read.part`, ≤512 KB each, ≤16 MB total, SCC:577)       | one id per read                                                   |
| `agent.pause`, `agent.resume` | `{ agentId }`                                                                                                                                                                                                                   | `agent.pause`                                                     |
| `config.changed`              | `{ version, view }`; the view "never holds a credential, a sign-in, a key, a relay secret or an owner-trusted section" (SCC:506)                                                                                                | `config.changed`                                                  |
| `kit.call`                    | home calls a tool that runs on the computer (diff, workspace, browser seat, local browser, compaction, instructions preview, `get_session_count`, `accounts_probe`; SCC:451)                                                    | `kit.call`                                                        |

**Computer → home calls.**

| Operation         | What it does                                                                                                                                                                                 | Feature id(s)                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `tools.list`      | the tools this agent may see, plus `toolsVersion`, optional `exposure`                                                                                                                       | `tools.list`, `tools.call.run`, `tools.list.exposure`                                       |
| `tools.call`      | run one DorkOS tool on the home under a named `runId` (and `backgroundWorkId`), optional `marks`, `turnFacts`, `images`                                                                      | `tools.call`, `tools.call.run`, `tools.call.marks`, `tools.call.facts`, `tools.call.images` |
| `computer.status` | every 30 s and at once when a run starts/ends: `bootId`, boot key, `held` runs, `owed` runs, live chats, `factsVersion` per agent, pending native asks, runtimes, outbox-full flag (SCC:511) | `computer.status`, `computer.status.runs`                                                   |
| `run.fact`        | `{ id, bootId, fact }`: `accepted`, `started`, `delivered`, `waiting_on_person`, `resumed_from_person`, `background_work`, `ended` (SCC:419)                                                 | `run.fact`                                                                                  |
| `records.put`     | `{ id, bootId, record }`, stored as "that computer's report" (SCC:497)                                                                                                                       | `records.put`                                                                               |
| `asks.raise`      | `{ id, ask }` → `AskAnswer`; the home builds the card and writes any standing decision                                                                                                       | `asks.raise`                                                                                |

**Kept only for a Mac linked to a hub** (never sent to an agent computer): `chats.list`, `session.send`, `session.interrupt`, `interaction.challenge`, `interaction.respond`, `viewers` (SCC:336-337).

**Minimum feature set to get turns** (SCC:361): `turn.start`, `turn.start.run`, `turn.stop`, `turn.answer`, `rules.copy`, `computer.status`, `computer.status.runs`, `run.fact`, `records.put`, `asks.raise`, `agents.sync`, `agents.sync.facts`, `tools.list`, `tools.call`, `tools.call.run`, `call.cancel`, `session.stream`, `agent.pause`, `sessions.end`. Without it: "A computer that is not ready gets no turns, and nothing is refused. Its agents' runs wait at admission with the reason `computer_not_ready`" (SCC:363). CAC adds `computer.stopping` for a cloud computer (CAC V23 at ~CAC:568).

**Step 6 ports and their wire forms** (SCC:341-357): P1 tools → `tools.list`/`tools.call`; P2 rules → `rules.put`/`rules.drop`/renewals; P3 agent facts → `agents.sync` + prompt facts in `turn.start`; P4 config → `config.changed`; P5 records → `records.put`, `run.fact`; P6 pause → `agent.pause`/`agent.resume`; asks → `asks.raise`; kit → `kit.call`; connection lease types → "Nothing crosses".

**Facts / records / the outbox on the computer.** Every `run.fact` and `records.put` not yet answered sits in a machine-store table `computer_outbox` (`id` ULID, `bootId`, `runId?`, `kind`, `body`, `createdAt`), survives restart, sent in order one at a time per run, bound 10,000 entries or 64 MiB; when full "nothing is dropped and nothing is refused: the status says the outbox is full, and the home's admission waits the computer's runs `computer_busy`" (SCC:667-673). The `started` fact is "committed and flushed to disk, before it hands the words to the runtime" (SCC:387). The home dedupes by `(computerId, bootId, callId)` in `wire_receipts` for 7 days (SCC:501, :640).

### 2.2 Wire shape

- **Transport: a WebSocket, dialled by the computer.** "It opens one WebSocket to its pinned home's origin, `https:` turned into `wss:`, at `/api/relay/computer`" (SCC:77). On a Mac home the paths are `/relay/computer` and `/relay/link`, "both outside `/api`" (SCC:269). Plain `http`/`ws` only for `ssh-forward` (host exactly `127.0.0.1` or `[::1]`) and `local-vm` (exactly `192.168.5.2`) (SCC:291).
- **Framing and crypto.** "Sealed, signed channel: X25519 keys per connection, Ed25519 signatures, ChaCha20-Poly1305 frames, one sequence number per direction" (SCC:55). Messages are `request` → `result`/`error` (home asks) and `call` → `call.result` (computer asks) (SCC:309). Every id that can outlive a connection is a ULID (SCC:309). Frame budget: one `turn.start` must fit `AGENT_COMPUTER_MAX_BODY_BYTES` = 786,112 bytes; content cap 560,000 bytes (SCC:369-381).
- **Not HTTP, not SSE, not MCP between sides.** The computer's agents reach DorkOS tools through the computer entry's own loopback `/mcp` and `/agent-mcp`, which forward each call as `tools.call` (SCC:463). The person's browser still uses SSE/HTTP to the home; reads of a remote chat go through a "forwarding runtime" on the home, one per computer and runtime type, typed `remote:<hostId>:<runtimeType>` (SCC:546).
- **Limits** (SCC:293-305): 30 s timeout for immediate requests; 16 home requests in flight; 32 streams; 16 computer calls in flight of which at most 8 held for a person; a reserved control lane for `rules.put`, `rules.drop`, `turn.stop`, `agent.pause`, `agent.resume`.
- **Liveness.** 30-second heartbeat; 90-second silence timeout; presence is a 90-second lease renewed by `computer.status` (SCC:256). An agent-computer pin "never closes its connection for idleness" (SCC:227).

### 2.3 Auth between sides

- **Bearer at upgrade.** "The relay secret rides the upgrade's `Authorization` header, never a frame" (SCC:77). The hub answers only if role `hub`, serving origin set, no browser headers, hub signing key loaded, "and the bearer matches a stored secret hash (`authorizeComputerDial`)" (SCC:80).
- **Handshake** (SCC:86-89): computer sends `hello` (its `computerId`, version range, ≤64 features, app version, nonce, fresh X25519 key); home answers `welcome`/`refuse` signed with its long-lived Ed25519 key under label `dorkos-session-relay/v1`; computer verifies against the key it pinned at link time and sends `finish` signed with its own key; home verifies against `LinkedComputerSchema.computerKey`.
- **Signing labels** (SCC:470-477): an exact list, each a whole line, none a prefix of another: `dorkos-session-relay/v1` (handshake, link answer) and `dorkos-agent-rules/v1` (rules copy, new in W10). The computer's key signs only `finish` and `link-request`, "it never signs a copy."
- **Role** is bound to the link code when minted, never read from the request (SCC:213); link messages move to v2 with `role`, `linkedVia`, `dialPath` in the signed answer (SCC:214).
- **One live instance.** A second dial with a different `bootId` while the live one is heard is refused with a fixed `409 conflict` and a `duplicate` event (SCC:237-246).
- **Per-run tokens.** The run's agent CLI token and local `/mcp` token "are made on the computer for each run, never sent over the wire", accepted only on loopback, revoked at run end and background end (SCC:463). On a Mac (step 6) the space side mints them (CSA:470; amended by SCC:1051).
- **No credentials cross.** "A Mac never hands a far computer a member's credentials ...; sign-ins on the far computer are its own" (SCC:273).
- **Hosted service never vouches for a key.** "The service only carries the code; it never vouches for a key" (SCC:113, citing `packages/cloud-api/src/agent-computers.ts:52-57`).

### 2.4 How a computer registers and is reached

- **It is never dialled into.** "The computer always dials. Nothing dials into a computer" (SCC:77). An agent-computer pin dials at boot and after every drop with backoff 1 s doubling to 60 s, ±20% jitter (SCC:227); after 24 h of refusals the wait grows to about an hour (SCC:225).
- **Linking.** One-time link code, minted by the owner (or by `dorkos machine add`, or the home for a cloud computer), bound to role, kind (`added`, `local-sealed`, `cloud`) and pipe; computer redeems at the link route with its own public key; keys pinned both ways (SCC:59, :213, :271, :725).
- **Pipes** (`linkedVia`): `https` (hub), `ssh-forward`, `local-vm`, and (added by CAC) `home` (SCC:291; CAC V22 at ~CAC:567). On a Mac each pipe "is a server of its own, bound to `127.0.0.1`, serving `POST /relay/link` and the upgrade at `/relay/computer` and nothing else" (SCC:277). Codes are bound to the pipe they were minted for; a redemption through any other pipe is refused and spends no code (SCC:271).
- **The record.** `space_computers` (SCC:706-719): `id` (home-minted ULID used as `dork:host:<id>`), `channelComputerId`, `name`, `kind` (`own`, `added`, `local-sealed`, `cloud`), `cloudComputerId`, `linkedBy`/`linkedAt`, `installHostHash`, `lastSeenAt`, `features`, `appVersion`, `events` (≤50). Read via `space-computers.list` / `.get` (`GET /api/space-computers`). Written only by link, unlink, presence and a person's rename; "No agent caller may write it" (SCC:727).
- **Placement and the runner lease.** `space_computer_agents` (`agent_id` PK, `host_id`, `home_path`, `desk_path`, `facts_version`, `placed_at`, `lease_until`); the placed computer holds a 5-minute runner lease renewed in the answer to `computer.status`; "When the lease lapses on the computer's clock, the computer ends every run and every background copy of that agent at once" (SCC:737-739). Only a person writes or moves a placement (SCC:737). Moving an agent is allowed only with no live run; old chats stay bound to the old computer and read-only (SCC:741-748).
- **Adding a machine** (SCC:773-785). `dorkos machine add <ssh destination> [--name]` uses the person's own `ssh`, checks OS/CPU/Node, installs the exact home version via `npm install -g dorkos@<version>`, makes a dedicated computer-side user and a second user for agent processes, opens a fixed `-R <far loopback port>:127.0.0.1:<pipe port>` reverse forward ("never to the home's main port and never dynamic"), passes the link code on stdin, starts the computer entry as a systemd user service (Linux) or launch agent (macOS). Also `machine list/remove/update`. Second path: over DorkOS's tunnel with a sign-in; "the hosted service never vouches for a key" (SCC:785).
- **The local sealed computer** (SCC:751-765): the guest runs the computer entry as user `dorkos`, separate from `agent` and `desktop`; it dials `192.168.5.2` (host as seen from the VM) on its pipe's port; linked at create with a code on the exec channel's stdin; guest DorkOS version pinned to the host's; the host-side OpenCode client and MCP bridge retire; chats bound to `computer-local` are rebound once to `remote:<hostId>:opencode`.

### 2.5 The permission gate design (GATE + SCC §5.3, §5.6)

**The rules copy** (GATE:79-97, SCC:465-493). One object per running turn: `label`, `version`, `computerId`, `agentId`, `runId`, `sessionId`, `level`, `tier`, `marks`, `chosenFull`, `areas`, `protectedPaths`, `roots`, `readFolders`, `heldFolders`, `nativeAllow`, `repoConsent`, `toolsVersion`, `notAfter` (sent as `lifeMs` over the wire); plus `phase`, `backgroundWorkIds`, `deadlineMs` (SCC:493). "What it never holds: a credential, a bearer, a connection's identity, the person-set floor itself (only its result), another agent's rules, or anything about people" (GATE:97).

**Signing and checks.** Signed with the home's Ed25519 key under its own label, canonical encoding, label checked before parse (GATE:99-104). The computer checks signature, label, its own id, known agent, a `runId` it was told to start, no lower version, life left (GATE:108; SCC:656). "Any failure means no copy, and no copy means the strictest behaviour" (GATE:108). After a restart the computer deletes every copy on disk without reading it (SCC:485).

**Life.** At most 5 minutes (`lifeMs ≤ 300,000`), counted on each side's steady clock; the home's view is longer by the 90-second silence timeout (SCC:479). "Neither side compares a wall-clock time with the other's."

**Where each decision is made** (GATE:59-73):

| Decision                                                                                                                                                                            | Where                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Whether a turn starts; level, tier, starting marks; every DorkOS tool call; which tools the agent sees; any connection use; who may answer a card; standing rules; the audit record | Space side, always             |
| A native tool's allow/ask/refuse; protected paths, shell guard, held folders, Never ask                                                                                             | Computer, from the copy        |
| Raising the outsider mark on a native read                                                                                                                                          | Computer raises, space records |
| Load gate, keep-awake, file boundary; the sandbox a runtime runs under                                                                                                              | Computer alone                 |

**Changes reaching a running turn** (GATE:114-125; SCC:480). Pushed, never polled. A stricter change needs an acknowledgement within 5 s or the home sends `turn.stop`; with none by the copy's end, runs wait `computer_not_ready`. A runtime that cannot tighten in place is interrupted when its mode lets through what the new level would ask or refuse ("Codex at full access is the plain case", GATE:123).

**Cards.** Native asks travel as approval events on `session.stream`; the home cleans and labels them with the computer's name, "never words it in DorkOS's own voice" (SCC:500). Answers go back as `turn.answer`, bound to run, ask id and input digest, once, before expiry; the home sends it "only after the same proof of the person that the local card needs: a passkey wherever answering that card in-process, or by `interaction.respond`, requires one" (SCC:415). "Always allow" becomes a space-side record from a closed set, never broad by prefix, never for teammate turns (GATE:149).

**What the home refuses from an agent computer** (SCC:427-442, signed by Security 2026-11-25 and 2026-12-12), keyed on the computer's record (`linkedBy`), reading `HUB_OWNED_ACTIONS` (50 ids) and `HELD_IN_A_MARKED_TURN` (19 ids):

- Hold list (e.g. `operator.update_agent`, `operator.config_patch`, `marketplace.install`, `mcp.*`): on an owner-linked computer "Runs at the agent's level, as on a Mac ... held for a card only when the run carries an outsider mark"; on a computer someone else linked "Held for a card, always".
- Bucket 1 (5 ids: `tasks_create`, `tasks_update`, `tasks_delete`, `permissions.request_access`, `connectors.request_connection`): runs at the agent's level; refused elsewhere.
- Bucket 2 (10 ids incl. `create_agent`, `operator.update_agent_boundaries`, `operator.update_agent_execution`, `mesh_unregister`, `relay_enable_adapter`): "Always held for a card on the home."
- Bucket 3 (9 ids incl. `permissions.change`, `mesh_register`, `create_extension`, `mcp.test`): refused.
- Other `destructive`: held for a card. Writes to computer records/placement/`machine.*`: refused. 13 hub-owned ids in no bucket: refused until Security files them. Any other `cloud.*` write: refused.
- Every call must name its `runId`; "a call without `runId` from an agent computer is refused" (SCC:423); the run's owner must be the channel's proven computer (SCC:424).

**Background work** (SCC:487-493; CSA:282-288). A copy may outlive its turn while background work is registered, in `phase: 'background'`, at the run's level and marks or stricter, hard deadline default four hours held by the home ("The home's refusal to renew past the deadline is what enforces it").

**Separate operating-system user.** "Must" on every computer that is not the person's own Mac; "Should" on a Mac. "Its purpose is to keep the signing key, the pin store and the cached copy from agent tools, not to fence agents in general" (GATE:210; GATE:110).

---

## 3. computer-side-starts-alone

**What "starting alone" means.** A computer entry composed of `infra` + `computer` steps only, with every space-side dependency taken as a port, that "boots alone, runs a turn on the test runtime against a space side that is a test double speaking only the ports, and stops cleanly" (I5 at CSA:198; CSA-I:22). Measured by a wall: "No computer-side file imports a space-side file, by value or by type: the wall's `space` column reaches zero" (I1, CSA:194).

**The entry.** `apps/server/src/computer-entry.ts` (CSA:620-626): composes `infra` and `computer`; serves only `/api/health`, loopback `/mcp` and `/agent-mcp`; takes as ports P1 tools, P2 rules, P3 agent facts, P4 config, P5 records sink, P6 pause, asks, turn-start input and the turn port's space face. Built as "A second esbuild entry beside the server's in `packages/cli/scripts/build.ts`" (CSA:622). "No image target (item 14) and no new CLI command: the role selects the entry (§7.2)." When `DORKOS_SERVER_ROLE=agent-computer`, "the CLI imports the computer entry's bundle instead of the full server" (CSA:613).

**Config it needs.** From CSA:611: "the agent computer is started with `DORKOS_SERVER_ROLE=agent-computer`, a key file path, and the cloud API origin, and nothing else that grants anything" (citing `packages/cloud-api/src/hubs.ts:30-42`). Loopback-only bind stays in `env.ts` (`DORKOS_HOST` rewritten to loopback; `DORKOS_ALLOW_INSECURE_BIND` refused for any role but `computer`, CSA:615). Config is read through a port: `ConfigReader { get, onChange }` and a writer that "may write only `runtimes` and `providers`" (CSA:480). Same `dork.db` file with all migrations, space tables empty (CSA:553). It takes the same instance lock and "never shares a `dorkHome` with a full server" (CSA:623).

**What it does NOT do.**

- No wire, no socket: "The ports here are shaped to the wire schema; nothing here opens a socket" (CSA:38).
- Not a long-lived own process on a Mac (item 7) (CSA:39).
- No image target (item 14) (CSA:40).
- No database split (CSA:41).
- No signed rules copy (CSA:42); no moving of trust decisions (CSA:43).
- Serves no person: person-facing surfaces (`core/auth` checks) are not mounted (CSA:634).
- Does not register `computer-local` (CSA:605).
- Does not change running-turn behaviour on a lowered level: "A running turn keeps its launch mode when a level is lowered, as today; reaching running turns ... is its own change, not part of this spec" (CSA:443).

**Steps and which are done** (build table CSA ~L675-700; status line CSA:10; "As built" markers listed at CSA:64, :381-435, :474, :509, :636):

| Step   | What                                                                                                | Linear                        | Stated state                                        |
| ------ | --------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------- |
| C1     | side map, `computer-wall` rule, baseline, checker                                                   | DOR-5158                      | landed (CSA:10)                                     |
| C2     | pure moves (~24)                                                                                    | New                           | landed (CSA:10)                                     |
| C3     | connections lease types to kernel (~27)                                                             | New                           | landed (CSA:10)                                     |
| C4     | test composition out of `runtimes/test-mode` (~16)                                                  | New                           | landed (CSA:10)                                     |
| C5     | read surfaces moved/filtered (~23)                                                                  | New                           | landed (CSA:10)                                     |
| C6     | front-door checks via `services/core/person-gate/`                                                  | New                           | landed; "As built (C6)" CSA:636                     |
| C7     | conversation folders to `services/conversations/`                                                   | New (DOR-5233 in as-built)    | landed; "As built (C7, DOR-5233)" CSA:64            |
| C8     | one gate, first half                                                                                | DOR-5183                      | landed (CSA:10)                                     |
| C9a    | tasks group to capabilities (90)                                                                    | DOR-4926, DOR-5183            | landed; "As built (C9a, DOR-5482)" CSA:381          |
| C9b    | other ten groups; hand gate removed                                                                 | DOR-5183, DOR-4926            | landed; as-built C9b-1 to C9b-10 (DOR-5483)         |
| C10    | the tools port                                                                                      | DOR-4926                      | landed; as-built C10-2 to C10-5d (DOR-5484)         |
| C11    | Claude Code glue on the port                                                                        | DOR-4926                      | "in part"; as-built C11-2, C11-2b, C11-3 (DOR-5485) |
| C12a-k | show each group to Codex/OpenCode/Doe                                                               | DOR-4926                      | "in part" (CSA:10)                                  |
| C13    | other record kinds on the facts sink                                                                | New                           | not marked                                          |
| C14    | asks                                                                                                | New                           | landed; "As built (C14)" CSA:509                    |
| C15    | computer tools kit                                                                                  | DOR-4925, new                 | not marked                                          |
| C16    | the rules object on a Mac                                                                           | New (DOR-5166 precondition 4) | not marked                                          |
| C17    | pause and holds through the computer face                                                           | New                           | not marked                                          |
| C18    | agent facts, per-run local `/mcp` token                                                             | New                           | landed; "As built (C18)" CSA:474                    |
| C19    | turn-start input                                                                                    | New                           | not marked                                          |
| C20    | config port                                                                                         | DOR-4925                      | not marked                                          |
| C21    | shared startup step functions                                                                       | DOR-4927, new                 | not marked                                          |
| C22    | `ServerRolePolicy`                                                                                  | DOR-4927                      | not marked                                          |
| C23    | the computer entry, import-graph test, CLI picks entry by role, old agent-computer branches deleted | DOR-5158                      | not marked                                          |

Starting count: "522 statements in 231 non-test computer-side files" at `ca404cfc4c` (CSA:83); C6's as-built says the `frontDoor` column fell "from 103 to 92 and `tables` from 22 to 21" (CSA:636).

---

## 4. turns-survive-restarts

**Run record** (`turn_runs`, TSR:601-640). One row per attempt: `id` (ULID; computer mints it only for a turn its runtime opened itself), `session_id`, `chat_seq`, `start_key`, `chain_id`, `asked_by_ref`, `agent_id`, `origin_json`, `opened_by` (`caller`/`runtime`/`recovery`), `status`, `wait_reason`, `attempt`, `attempt_reason`, `continues_run_id`, `queue_message_id`, `source_ref`, `runtime`, `runtime_turn_ref`, `account_ref`, `playbook_id`, `owner_epoch`, `lease_until` (renewed every 20 s), `not_after`, `waiting_on_person`, `ending`, `ending_detail`, `lost_background_json`, `recovery_decided_at`, timestamps. "It holds no words of the turn" (TSR:637). Partial unique index on `(session_id) WHERE status IN ('starting','started','running')` = one writer per chat. Eight statuses (`queued`, `starting`, `started`, `running`, `ended`, `settled`, `cancelled`, `superseded`) and fifteen legal transitions (TSR §4.3). Endings are "as observed": `completed`, `failed`, `stopped`, `limited`, `refused`, `shutdown`, `process_died` (TSR §4.4); SCC adds `lost_contact` (SCC:629).

**Outbox** (`turn_effects`, TSR:938-966). Columns: `id`, `kind`, `key` (unique idempotency key), `run_id`, `session_id`, `payload_json` ("References and fixed DorkOS copy only"), `delivery` (`repeatable`/`once`), `state` (`pending`, `leased`, `done`, `dropped`, `unknown`, `expired`), `available_at`, `not_after` (required on every follow-up), `lease_owner`, `lease_until`, attempts, outcome. Written "in the same transaction as the state change that causes it". One leased worker per process, 60-second lease renewed every 20 s. Effect kinds: `start_turn`, `deliver_room_handoff`, `report_to_parent`, `post_room_outcome`, `wake_chat`, `deliver_beat_raise`, `continue_after_restart`, `lost_work_wake`, `notify_person` (TSR §6.2). Two carried rules: "A timeout is not proof that work drained" and "An effect whose outcome is unknown is never retried or replayed" (TSR §6.2 end). Note: this is the home's outbox; the computer's own outbox (`computer_outbox`) is SCC's (§2.1 above).

**Capped recovery** (TSR §7). Runs once per boot before the worker starts, each run decided in one transaction (TSR §7.3). A dead `starting` run goes back to `queued`; a dead `started` run ends `process_died` with `delivery: unknown` and a person's words come back as a restored draft; a dead `running` run continues only if, among other checks, the runtime declares `continuesInterruptedTurn` and the chain has fewer than 3 continuations (`RUNS.RESTART_CONTINUE_MAX = 3`, TSR §7.1). Age bound 24 h (`RUNS.RESTART_AGE_BOUND_MS`). Runtime table (TSR §7.2): `claude-code` continues (flipped in T18, measured on CLI 2.1.304), `codex` (T19a, CLI 0.163.0), `opencode` (T19b, 1.19.3), `doe` (T19c, with dangling-call repair), `test-mode` true, `computer-local` false ("does not pass conformance yet (DOR-4902)").

**For remote computers** (SCC §6.5, amending TSR). A run on another computer is owned by `host:<hostId>:<bootId>`; the home's boot recovery "skips runs owned by a computer"; a computer's new boot makes earlier runs "awaiting its computer" until its outbox is delivered, then `decideLeftoverRun` applies TSR's rules (SCC:626-627).

**Built vs planned.** TSR:10 says T1-T19c landed except T17d; T17d, T20 (DOR-5223), DOR-5621 and DOR-5622 open. T16 is a Tier B process-level proof in `apps/e2e`. Child issue Q (`turn_runs` and `turn_effects` move to the space store) is "In roadmap item 16" (TSR:1278). DOR-5162 (computer side as its own process) is a follow-on spike, not built here (TSR:11, :39).

**The proofs folder** (`turns-survive-restarts/proofs/`): `README.md` plus one file per step. TSR §8 lists T1-T15 (TSR:1197); the folder also has t16, t17 (T17a), t17b, t17c, t17d, t18, t19a, t19b, t19c, t20. README: "Next free block: F159 to F168, K59 to K63." Each file's first `Status:` line:

| File       | Status line (quoted, shortened)                                                                               | Work item                                | PRs                     |
| ---------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------- |
| t1         | built                                                                                                         | DOR-5211                                 | #4349, #4352            |
| t2         | built                                                                                                         | DOR-5230                                 | #4370                   |
| t3         | built                                                                                                         | DOR-5212                                 | #4423                   |
| t4         | built                                                                                                         | DOR-5231                                 | #4381                   |
| t5         | built                                                                                                         | DOR-5232                                 | #4401                   |
| t6         | "in progress: the session relay and spin-offs are built; chat messages and the chat box moved to T6b and T6c" | DOR-5214                                 | #4619                   |
| t6b        | "in progress: chat messages are built; the chat box moved to T6c"                                             | DOR-5503                                 | #4628, #4642 (DOR-5512) |
| t6c        | built                                                                                                         | DOR-5510                                 | #4739                   |
| t6d        | built                                                                                                         | DOR-5505                                 | #4653                   |
| t6e        | built                                                                                                         | DOR-5511                                 | #4760                   |
| t7         | built                                                                                                         | DOR-5215                                 | #4615                   |
| t8         | built                                                                                                         | DOR-5216                                 | #4611                   |
| t9         | built                                                                                                         | DOR-5217                                 | #4695, #4705            |
| t10a       | built                                                                                                         | DOR-5221                                 | #4710                   |
| t10b       | built; "#4833 was reverted (#4898) and re-landed"                                                             | DOR-5532, DOR-5537                       | #4734, #4765, #4833     |
| t11        | built                                                                                                         | DOR-5218                                 | #4612                   |
| t11b       | built                                                                                                         | DOR-5500                                 | #4790, #4825, #4826     |
| t12        | built                                                                                                         | DOR-5219                                 | #4609                   |
| t13        | built                                                                                                         | DOR-5220                                 | #4616                   |
| t14        | built                                                                                                         | DOR-5213                                 | #4360                   |
| t15        | built; K6f and K6h are a follow-up ticket's                                                                   | DOR-5234 (+DOR-5602, DOR-5496, DOR-5508) | #4607, #4624, #4631     |
| t16        | built                                                                                                         | DOR-5224                                 | #4622                   |
| t17 (T17a) | built                                                                                                         | DOR-5233                                 | #4978                   |
| t17b       | "in progress in three pull requests ... 1a pending"                                                           | child of DOR-5233                        | none                    |
| t17c       | "built" but "Pull requests: none yet (one pull request for the whole step)"                                   | child of DOR-5233                        | none                    |
| t17d       | not built                                                                                                     | child of DOR-5233                        | none                    |
| t18        | built                                                                                                         | DOR-5229                                 | #4658                   |
| t19a       | built                                                                                                         | DOR-5225                                 | #4665                   |
| t19b       | built                                                                                                         | DOR-5226                                 | #4792                   |
| t19c       | built                                                                                                         | DOR-5227                                 | #4668, #4812            |
| t20        | not built                                                                                                     | DOR-5223                                 | none                    |

The T18 evidence (CLI 2.1.304, ~0.10 USD across three tries) is kept "on the operator's drive (`evidence/2026-11-28-t18-claude-code/`), not here" (TSR §7.6).

---

## 5. Agent-computer MVP and cloud agent computers

### 5.1 What the agent computer is

- **MVP (local).** "One Linux computer runs on the current Apple Silicon Mac, behind an experiment. Its runtime, files, browser and vendor login live inside it. The person sees that same desktop in DorkOS and can take over" (MVP-I:12).
- **Cloud (item 14).** "A **cloud computer** is a cloud agent computer: the computer side of DorkOS, in a box the hosted service starts and stops. Its **home** is the person's DorkOS in the cloud" (CAC:19).
- **In SCC's record**, `kind` is one of `own`, `added` (SSH/tunnel), `local-sealed` (the VM), `cloud` (SCC:713).

### 5.2 Who provisions the machine

| Kind               | Provisioner                                                                                                                                                                          | Source              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| Local sealed (MVP) | DorkOS itself on the person's Mac: managed pinned Lima release for darwin/arm64, VZ backend, installed into DorkOS-owned storage with SHA-256 verification; pinned ARM64 Linux image | MVP:37-38; MVP-T:15 |
| Added machine      | The person's own box over their own `ssh`; DorkOS installs itself with npm and makes two users and an OS service                                                                     | SCC:773-783         |
| Added over tunnel  | The person runs "one install line on the far machine", signs in, approves on the home                                                                                                | SCC:785             |
| Cloud              | "the hosted service" (DorkOS Cloud) through `packages/cloud-api`: `POST /v1/computers` create, `/start`, `/stop`, `DELETE`, `/link-code`                                             | CAC:54-70           |

The specs name no outside compute provider for cloud computers: "the hosted service" is the only provider named (CAC throughout). "The image's build and hosting" is out of scope: "The hosted side builds the image from what this repo publishes" (CAC:45).

### 5.3 Image / bootstrap

- **MVP guest.** "Pinned ARM64 Linux image with digest verification, Node/git, OpenCode, Chromium, Xvfb/Openbox and a bounded PNG framebuffer and typed input helper. Package/bootstrap commands are DorkOS-owned and reproducible. No dependency installed globally on the host" (MVP:38). Non-root `agent` user, separate desktop UID owns Xauthority, Chromium has no CDP listener (MVP-IMPL:41). Guest firewall denies host-loopback, private/LAN, link-local/metadata, unsupported IPv6; allows DNS, DHCP renewal and the scoped bridge (MVP:69; MVP-IMPL:41). "Never promise a one-minute cold VM setup" (MVP:87).
- **Local sealed under SCC.** "The guest's DorkOS is the host's exact version, installed by the guest recipe from the pinned artifact (`services/computers/backend/artifact-pins.ts`)" (SCC:760).
- **Cloud.** Boots with `DORKOS_SERVER_ROLE=agent-computer`, the key file's path and the API origin, nothing else that grants anything (CAC:325). Boot checks refuse to start unless: `DORKOS_AGENT_COMPUTER_INSTANCE_KEY` is not set at all; `DORKOS_AGENT_COMPUTER_INSTANCE_KEY_FILE` is owned by the server user, mode owner-only, key ≥16 chars; `DORKOS_CLOUD_API_URL` is `https` with no path; server not root, and the agent user exists and cannot read the key file, `session-relay/` or the outbox (CAC:327-332). The image recipe "this repo publishes" includes the computer entry, OpenCode and agent user `dorkos-agent` (Z5, CAC build table; CAC:349).
- **SSH machine.** `npm install -g dorkos@<version>` with the home's exact version (SCC:777).

### 5.4 Vendor logins (Claude / Codex sign-ins on the computer)

- **MVP:** "Sign in starts the unmodified vendor program inside the guest and displays its terminal/browser in the app. Auth data remains vendor-owned inside that computer. DorkOS does not read, copy, log or intermediate Claude tokens or host vendor stores" (MVP:67). "API keys are not imported for this MVP. User login inside the actual guest program is the only supported inference source" (MVP:69). "Computer runtimes refuse DorkOS credits for this increment" (MVP:55). Completing a sign-in was never verified: "Completing account sign-in and receiving a model reply remain unverified" (MVP-IMPL:33, :63).
- **SCC (any far computer):** "sign-ins on the far computer are its own" (SCC:273). The config view may carry, for a Claude Code computer, "the account section `initClaudeAccountApplier` acts on, as account references only" and never a credential or sign-in (SCC:506).
- **Cloud:** runtime "runs headless as the agent user, with no sign-in of its own and no account secret; it reaches models only through the token of §8.2" (CAC:347). "'Runs on' is fixed to DorkOS's own AI on a cloud computer. No other model, sign-in or key is used" (CAC:357). "Claude Code and Codex on a cloud computer" are a non-goal (CAC:48), "later, each with its own spec" (CAC:346).
- **DAC (archived):** "The computer is sealed: no sign-in, no account secrets, no connections, no settings" (DAC:22).

### 5.5 How the computer gets its agent

- `agents.sync` put from the home (SCC:455): allow-listed manifest fields only (`name`, `displayName`, `description`, `runtime`, `model`, `effort`, `persona`, `personaEnabled`), identity files by name, packages only as references to ones "its home installed and approved" with a `contentHash`; "The computer never installs from the wire alone". Stored read-only at `<data>/agent-computer/synced/<agentId>.json`, folders at `<data>/agent-computer/agents/<agentId>/home` and `.../desk` (SCC:461). "never reads it for a trust decision" (SCC:455).
- Sync is sent when a person places the agent (W18), on manifest changes, and on each status that shows a stale `factsVersion` (SCC:458).
- Cloud: "Works on" chosen at creation, "Cloud" the default on the web; placement written by the person's own create request; DorkBot is made and placed by the home when the first cloud computer links (CAC:311-319).
- MVP: one computer-scoped `OpenCodeRuntime` instance, a host metadata-only workspace anchor mapped structurally to `/home/agent/project` (MVP:53).

### 5.6 Storage

- MVP: "Guest-owned persistent disk"; "The persistent disk is never deleted by stop, experiment disable or server shutdown" (MVP:49); "Projects and home survive a stop" (MVP-I:12).
- SCC computer storage table (SCC:675-686): pin and signing key (protected), synced copies, rules copies on disk (deleted at boot), in-memory run sets, `computer_outbox`, runtime transcripts "as today (runtime-owned, ADR-0310)".
- Cloud: contract describes "its volume" (CAC:56); `DELETE /v1/computers/{id}` removes "The computer, its disk and its snapshots" (CAC:60); out of credits: "Your data is kept" (CAC:256). Chat transcripts stay on the computer; the home keeps no copy (CAC:305, open question 1).

### 5.7 Checkpoint / sleep / wake

- **Cloud start rule** (CAC §4): the home asks for a start only when a run waits `computer_away` for a stopped cloud computer, when the owner presses Start, or once after creating it; "one start, however many runs wait" (CAC:165). Start reasons `turn`, `viewer`, `beat` are "for metering only" (CAC:155). No first status within 5 minutes → shown as not started, retried 30 s doubling to 15 min (CAC:180).
- **Cloud stop rule** (CAC §5): the hosted service stops an idle computer from its busy report (`PUT /v1/agent-computers/self/activity`); `busy: true` holds 600 s; busy while it holds a live run, renewed background work, or owed facts; a run waiting on a person keeps it busy for 30 minutes (CAC:195-207). Idle window 600 s (`AGENT_COMPUTER_IDLE_WINDOW_SECONDS`, CAC:372). Six-hour cap stops it "whatever `busy` says" (CAC:59, :272). On SIGINT it refuses new turns (`computer_stopping`), ends live runs `shutdown`, sends a goodbye status `stopping: true`, exits within five seconds (CAC:213-218).
- **Snapshots/checkpoints:** only mentioned as deleted with the computer (CAC:60). No checkpoint/restore of a running turn is specified; a turn cut by a stop ends `shutdown` and "OpenCode declares `continuesInterruptedTurn: false`" so nothing continues on a cloud computer today (CAC:222). (Note: TSR §7.2 says OpenCode flipped to `true` in T19b; see §7.)
- **Waking the home:** a cloud home ends its own wake by its own idle rule; it is not idle while a start is outstanding (≤5 min after each call) or a computer is connected (CAC:370). A cloud computer that owes facts may ask the hosted service to wake its home with its instance key, at most one a minute and 30 an hour (CAC:371).
- **MVP:** stop retains disk; start reconnects; "Closing a viewer leaves the computer running" (MVP:63); no automatic boot at server start (MVP-IMPL:53).
- **Mac home sleeping (added machine):** the Mac stays awake while a computer it is home to has a live run (SCC:789).

### 5.8 Cost model as stated

- Cloud: "A cloud computer costs hours only while it works: it stops when idle, and only for work does it start" (CAC:35). Model tokens are minted by the computer with its own key via `POST /v1/inference/tokens`, short-lived, "billed to the account", limits per computer and per account (CAC:62, :354-355). Entitlement `cloudComputers` sets how many (CAC:64); a refusal needing a card is `entitlement_required` (CAC:58, :313). "No prices and no plan names appear" (CAC:313); "Prices and plans" are a non-goal (CAC:46).
- MVP: "No paid model or cloud use is authorized by bootstrap" (MVP-I:14); evidence reports zero inference tokens (MVP-IMPL:29, :53).
- Gate note: per turn "two round trips plus one per DorkOS tool call and one per card" (GATE:184), amended to three by SCC (SCC:1061).

### 5.9 Tasks and their status

**MVP tasks** (MVP-T, MVP-J): 1.1 managed Linux computer and guest (size xl); 1.2 route admitted sessions to the computer OpenCode runtime (xl); 1.3 authenticated computer API and app experience (xl); 2.1 verify, review and ship (large). No status field in the JSON. MVP-IMPL / MVP-H record local implementation and installed-package qualification done (installed package `cb3e681426`, tarball SHA-256 given, MVP-IMPL:53), with "protected merge and fresh merged-package qualification" remaining (MVP-H:27, :31). Unverified at the end: vendor sign-in completion, model reply, raw keyboard shortcut delivery (MVP-H:36).

**Cloud steps** (CAC build table, CAC:494-513; order CAC:515):

| Step | What                                                                                                                                | Linear                 | Stated state                                |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------- |
| Z0   | test hosted service serves every computer route                                                                                     | New, under DOR-2939    | not marked                                  |
| Z1   | contract change: `time_limit`, busy-before-stop rule, home-awake rule, widened wake, idle window, three answers, split of `hubs.ts` | New (`cloud-contract`) | "Z1 has landed (DOR-5363, #4569)" (CAC:366) |
| Z2   | hosted client for computers (`services/core/cloud/computers.ts`)                                                                    | DOR-2939               | not marked                                  |
| Z3   | making and linking                                                                                                                  | DOR-2940               | not marked                                  |
| Z8   | the starter                                                                                                                         | DOR-2939               | not marked                                  |
| Z9   | owner's Start and Stop                                                                                                              | DOR-2939               | not marked                                  |
| Z4   | computer side in the cloud (boot checks, assignment, old shape removed)                                                             | DOR-2940               | not marked                                  |
| Z5   | separate agent user `dorkos-agent`, image recipe                                                                                    | DOR-3067               | not marked                                  |
| Z6   | model access                                                                                                                        | DOR-2940               | not marked                                  |
| Z7   | busy and graceful stop                                                                                                              | DOR-2940               | not marked                                  |
| Z15  | stop meeting work, `computer_stopping`                                                                                              | DOR-2940               | not marked                                  |
| Z16  | what keeps a home awake                                                                                                             | New, under DOR-2939    | not marked                                  |
| Z10  | what a person sees                                                                                                                  | DOR-2939               | not marked                                  |
| Z11  | "Works on: Cloud"                                                                                                                   | DOR-2939               | not marked                                  |
| Z12  | DorkBot and web onboarding                                                                                                          | DOR-2941               | not marked                                  |
| Z13  | packages that do not work on cloud agents                                                                                           | DOR-2940               | not marked                                  |
| A10  | when credits run out                                                                                                                | DOR-2942               | not marked                                  |
| A11  | export and import one agent                                                                                                         | DOR-2943               | not marked                                  |
| Z14  | browser spec `cloud-agent.spec.ts`                                                                                                  | DOR-2962               | not marked                                  |

### 5.10 Named outside providers and tools

| Name                                                               | Where                                | What the spec says                                                                                                                                                                   |
| ------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Lima / Apple VZ                                                    | MVP-I:24, MVP:37, :40; SCC:136, :753 | Chosen backend for the one local VM; "Lima's default host mounts and host-loopback network access must be explicitly removed or blocked" (MVP-I:24); darwin and arm64 only (SCC:753) |
| QEMU                                                               | MVP-I:22                             | The older Browser stack: "has no accepted complete asset export, first frame or durable reopen/crash proof"; not reused wholesale                                                    |
| Podman                                                             | MVP-I:24, MVP:108                    | "Unnecessary for one dedicated VM; omit it"                                                                                                                                          |
| Docker                                                             | MVP:16; MVP-T:15; SCC:136; MVP-H:27  | MVP must not require Docker; DorkOS ships Docker images "(no agent-computer target)" (SCC:136); a dependency patch had to be added to "Community Docker contexts" (MVP-H:27)         |
| systemd / launchd                                                  | SCC:780                              | Service manager for an added machine's computer entry                                                                                                                                |
| npm / install script / Homebrew / desktop app                      | SCC:136, :777                        | Existing ways DorkOS installs; SSH add uses npm                                                                                                                                      |
| OpenCode                                                           | MVP throughout; CAC:344              | The only runtime in the MVP guest and on a cloud computer for now                                                                                                                    |
| Doe                                                                | CAC:345                              | Waits for "Spike: Doe on a cloud agent computer"                                                                                                                                     |
| "the hosted service" / DorkOS Cloud via `packages/cloud-api`       | CAC throughout; SCC N8               | The only provider for cloud computers                                                                                                                                                |
| Fly, Sprites, Vercel, E2B, Modal, Daytona, Cloudflare, Firecracker | none                                 | Not named anywhere in these specs (searched all listed folders)                                                                                                                      |

---

## 6. What's left: every "not built", "later", "out of scope", "open question" line

### 6.1 space-computer-contract and gate note

- Not built (SCC:31-33, SCC-I:31-32): the forwarding runtime on the space side "Not built" (at ideation time); "A Mac running its own turns through the contract: Not built".
- Absent at spec time (SCC:62-73): per-run stop, run facts, records, asks, config notice, pause, rules copy and pushes, home calling a tool on the computer; second signing label; Mac signing key and endpoint; space face `stop`/`answer`/`isLive`; forwarding runtime; computer record; one runner; install on another machine; wire conformance suite.
- Non-goals (SCC:41-47): starting/stopping cloud computers, their image, link code from assignment (item 14); account directory, one sidebar grouped by computer, linking a Mac from the web (item 13); team spaces (item 15); private space as tenant (item 16); the own-process test (item 7); what travels with an agent between computers or homes, what a cloud agent may do on a Mac, which connections it uses there, how a Mac reaches cloud agents (ADR `261125-113808` "Still open"); changing the five chat operations.
- Later steps not yet built: W9, W10, W13, W15-W24 (SCC:1003-1018). W24 "gets its own plan read" (SCC:1018).
- New tickets to file: W9 under DOR-5157; a ticket for moving `space_computers`, `space_computer_agents`, `chat_computer_bindings`, `remote_chat_queue`, `wire_receipts`, `wire_call_outcomes`, `wire_pending_answers` to the space store (SCC:1024).
- "The tie step 6 names between the browser tables and space tables ... must be cut before an agent on another computer uses the agent's browser; until then W15 refuses ... a start that asks for the browser on a remote computer" (SCC:1024; DOR-5281).
- 13 `HUB_OWNED_ACTIONS` ids "in no bucket" are refused "until a pull request Security reads files it in a bucket" (SCC:437).
- "Moving an agent to another home ... needs its own design and is not built here" (SCC:749).
- Asks from another computer answered `unwired` "Until W19 keys consent by computer" (SCC:499).
- Optional `AgentRuntime` members left out of forwarding runtimes; "Adding one needs a row here and a case in §15" (SCC:573).
- `continuesInterruptedTurn` and `wakesForLostBackgroundWork` "`false` until a measured run over the wire proves otherwise" (SCC:569).
- Risks (SCC:1086-1097): large trust surface; callers that still call a runtime directly; time across machines ("a judgment call to tune"); runs awaiting a computer that never delivers; full outbox; chats unreadable while their computer is away; fragile SSH forwards; Mac kept awake; browser tie; version drift on added machines.
- Open questions with picks (SCC:1099-1109): 1 SSH first; 2 chat's computer recorded on the home; 3 background copy (decided, signed); 4 what travels with an agent etc. ("not on this contract"); 5 placement as a home record; 6 computer makes per-run tokens; 7 no-turns for a computer missing features; 8 Mac stays awake; 9 no move with a live run.
- Gate note "Open for Security, for sign-off" on background copies: specified and signed in SCC, "It stays listed here until the step that builds it lands" (GATE:249).
- Gate note: "On a person's own Mac this is recommended, not required for this build" (separate OS user, GATE:110).
- Gate note §6: the lint ratchet on runtime imports "reaches zero when the computer entry's wall (DOR-5158) can hold" (GATE:167).
- Gate note, DOR-3177: a running turn keeping its launch mode when the level drops is "Out of scope" in today's code (GATE:123).

### 6.2 computer-side-starts-alone

- Left to later parts (CSA-I:46-51): the wire and forwarding runtime (item 8); the own-process test (item 7); an image target (item 14); splitting the database (item 16).
- Non-goals (CSA:36-43): the wire; own long-lived process; image target; DB split; the signed copy; moving trust decisions.
- Steps not marked landed: C11 and C12 (partial), C13, C15, C16, C17, C19, C20, C21, C22, C23.
- "`core/cloud` and `core/usage` leave with DOR-4925's kernels or a new issue, 'cloud and usage off the computer side' (New issue)" (CSA:194).
- A new issue brings `conversations` under the turn-port rule after T6b (CSA:62).
- Reaching running turns on a lowered level (DOR-3177) "is its own change, not part of this spec" (CSA:443).
- `get_session_count` and `accounts_probe` reach the computer through the runtime registry "until C15" (CSA:328).
- Risks (CSA:721-731): 39 tools appear on Codex/OpenCode/Doe one group at a time; held calls on loopback runtimes may not wait; Claude Code background work past four hours loses DorkOS tools; one-time warm-process relaunch per conversion PR; two gates while tools move; front-door code (`core/cloud`, `core/usage`) on the computer after C23; empty space tables on a computer; boot order; counts drift.
- Open questions with picks (CSA:733-740): 1 Claude Code keeps its in-process SDK server; 2 lists past 256 tools drop newest mini apps' tools; 3 room seat tables are space tables; 4 background copy for remote (later settled in SCC).

### 6.3 turns-survive-restarts

- Open (TSR:10): T17d, T20 (DOR-5223), DOR-5621, DOR-5622. Proof files also show t6, t6b, t17b "in progress".
- Non-goals (TSR:34-41): unified transcript store; computer side as its own long-lived process (DOR-5162); the wire (item 8); playbook rules (DOR-5156); memory budget numbers (DOR-5192); changing Stop or pause behaviour.
- Child issue Q, the move to the space store, is in roadmap item 16 (TSR:1278).
- A task's run "does not continue yet (DOR-5509)" after a restart (TSR §7.3 step 4).
- `computer-local` `continuesInterruptedTurn: false`; "it does not pass conformance yet (DOR-4902)" (TSR §7.2 table).
- Risks (TSR:1284-1292): two paths while callers move; a dead turn's half work; T2 changes dispatcher waits (up to 10 min); partial unique index may expose a double writer; lease timing on a sleeping laptop; cap and deadline values "are judgment calls to tune from real use".

### 6.4 agent-computer-mvp

- Deferred (MVP-I:14; MVP:33): "Cloud computers, transfer, shared-drive management, fleets, other host platforms and the trusted-default rollout are deferred"; non-goals also list templates, Windows/Linux/Intel hosts, all runtime backends, Community convergence, TanStack Sandboxes; "The old Browser programme remains paused."
- Remaining (MVP-IMPL:61-63; MVP-H:29-37): current-head independent review, protected merge, merged-package qualification; completed vendor sign-in and model reply unverified; raw keyboard shortcut delivery unverified; "Broader transfer on DOR-2748 stays open."
- Pending documentation: an experimental local guide, a proposed local-computer backend ADR (MVP:95, :112).

### 6.5 cloud-agent-computers

- Left to later parts (CAC-I:43-49; CAC:39-48): the home-computer contract (item 8); team spaces (item 15); a second computer for one person; moving an agent between homes and changing "Works on" later; a copy of a computer's chat history on the home; the image's build and hosting; prices and plans; Claude Code and Codex on a cloud computer; Doe waits for its spike.
- Not built at `c15bf6aa51` (CAC:77-92): key file not read anywhere; DorkBot has no cloud branch; no "Works on" or web onboarding; app calls none of the computer routes (CAC:74).
- Security owed: "A threat model for a cloud computer in this shape is owed ... before Z4 merges" (CAC:379); H6 rows must be signed again "Until Security signs ... Z3 and Z12 do not merge" (CAC:530).
- Old tickets DOR-2939 to DOR-2943 "hold the older text" and need banners and splits first (CAC:527).
- Risks (CAC:521-530): computer kept on by work it cannot finish; slow cold starts; idle window is the hosted side's; shared files between agents; the hosted side's pace; older hosted service cannot wake a home; widened signed rows.
- Open questions with picks (CAC:587-596): 1 no chat history copy; 2 no batching of due work; 3 30-minute busy for a waiting ask; 4 Doe after spike; 5 agents may read each other's folders; 6 a computer linked first by someone else, left to Security's threat model.

### 6.6 DAC (archived) open questions (DAC:112-116), now answered elsewhere

1 creating a Mac agent from the web (Y13:238: a page move); 2 chat stream copy on the hub (CAC: no); 3 agents reading each other's files (CAC H7: yes); 4 Cloud carrying the link code vs vouching (CAC open question 6 to Security); 5 what a computer may reach (contract `agent-computers.ts:43-50`, CAC:56).

### 6.7 your-dorkos-on-the-web and team spaces

- Y13 leaves out (Y13-I:63-68): cloud agent computers (item 14); team spaces; private space tenant; publishing; "Two homes working together: what a cloud agent may do on the Mac, where a room shared by a Mac agent and a cloud agent lives, and how a message between them is carried and trusted. It is its own later piece of work, with its own ticket"; moving a home or agent; a copy of a Mac's chats in the cloud.
- Y13 design tickets not built (Y13:801): "Two homes working together", "'At this computer' on a person's DorkOS in the cloud", "Offer a move of the whole space to a Mac".
- Y13:338: "Until item 14 the cloud home holds no agent with a schedule for a person with a Mac".
- TEAM: C9 (wake for a mention) "Not built" (TEAM:60); most of what is left "touches the space server's code, which is frozen until the Community Space opens" (TEAM-I:19); full design of the space server's half "is written after the Community Space opens" (TEAM-I:29).

---

## 7. Contradictions and drift between specs

1. **Who holds a sign-in on the computer.**
   - MVP: inference source is "User login inside the actual guest program", and computer runtimes "refuse DorkOS credits" (MVP:55, :69).
   - CAC: a cloud computer runtime has "no sign-in of its own and no account secret", "Runs on" fixed to DorkOS's own AI credits (CAC:347, :357); H5 "runs on DorkOS's own AI credits and nothing else" (CAC:143).
   - DAC (archived): "no sign-in" on the sealed computer (DAC:22).
   - SCC: "sign-ins on the far computer are its own" (SCC:273) and the config view carries Claude account references for a Claude Code computer (SCC:506).
   - SCC §10 for the local sealed computer says nothing about which inference source survives the move onto the contract. The MVP's vendor-login-only rule and the cloud's credits-only rule are opposite defaults for two kinds of agent computer.

2. **`DirectoryAgent.worksOn`.** SCC:721: `worksOn` "is projected only for an agent placed on a `cloud` computer ... (item 13 wires the report)". Y13 X19 (Y13:663) replaces that with "`worksOn` is not written: the app reports no agents to the account directory" (`agents: []`). SCC's text still has the old sentence; Y13 lists it as an amendment for the architect to apply.

3. **Answers to native cards and passkeys.** DAC:53: "`interaction.respond` from that hub needs no passkey, because the person signed in at the hub." GATE §5 (GATE:147) says the answer "goes back as `interaction.respond`". SCC:415 replaces both: agent computers get `turn.answer`, sent "only after the same proof of the person that the local card needs: a passkey wherever ... `interaction.respond` requires one" (amendment SCC:1064, :1069).

4. **Who mints the per-run tokens.** CSA:470 (as written): "The agent's token for DorkOS's own CLI and the local `/mcp` token are minted by the space side per run and handed with the start." SCC:463: over the wire they "are made on the computer for each run, never sent over the wire". SCC treats this as a deliberate departure and amends CSA §5.3 (SCC:1051).

5. **Lowered level reaching a running turn.** GATE operator ruling 2: "Lowering an agent's level reaches running turns ... on a Mac too" (GATE:256). CSA:443: "A running turn keeps its launch mode when a level is lowered, as today; reaching running turns ... is its own change, not part of this spec." SCC carries it as a Must over the wire (W20; SCC:815) and "on a Mac, step 6's C16" (SCC:815), which CSA's own C16 text does not include.

6. **How the rules copy is delivered, and its life.** GATE §3: copy goes with `turn.start` ("it gains the signed copy", GATE:136); `notAfter` as a time (GATE:95, :102); stricter change unacknowledged → `session.interrupt` (GATE:125). SCC: `rules.put` before `turn.start`, life as `lifeMs` on a steady clock, unacknowledged → `turn.stop` (SCC:469-480). Recorded as amendments to apply (SCC:1058-1062; GATE:251).

7. **Computer without the minimum features.** GATE allows "no turns, or only the strictest level with no native allows" (GATE:220, :232). SCC picks "no turns" (SCC:363, open question 7 at SCC:1107).

8. **Idle close of an agent computer's connection.** DAC §2 originally closed after the idle window; SCC W4: "It never closes its connection for idleness" and notes "This departs from `design-agent-computers.md` §2" (SCC:227). DAC:53 now carries the amended text.

9. **Starting a cloud computer, and `503`.** DAC:84-86: the hub starts a computer when someone "opens a chat's history", answers `503` with `Retry-After` while starting, and "One wake serves every due beat". CAC H1/H2 and §15 drop all three: never start for looking, never refuse, no batching (CAC:139-140, :589-590; V1-V3 at ~CAC:546-548). But Y13/CAC H2 still allow a `503` with `Retry-After` from the hosted front door while a cloud _home_ sleeps (CAC:140, DOR-5465).

10. **DorkBot setup grant and cross-computer teammate tier.** DAC §3 (DAC:77-78): DorkBot setup grant and pair allowances; cross-computer turns at teammate tier. CAC drops both (CAC:321, verdicts at ~CAC:422-423).

11. **Placement field.** DAC original §1 and parent A7: `worksOn` in `.dork/agent.json`. SCC §9: a home record `space_computer_agents` that only a person writes (SCC:737); DAC:36 already amended. CAC H6 widens "who writes placement" to include "the home at link and at DorkBot's first placement" (CAC:384), against SCC's signed row "a person only" (SCC:848).

12. **Which contract file.** CSA:611 and CSA references cite `packages/cloud-api/src/hubs.ts:30-42`; CAC-I:18 and :26 also say `hubs.ts`. CAC:56 says "Z1 split the old `hubs.ts` ... there is no `hubs.ts`", and SCC:113 says the boot text "was `hubs.ts` until item 14's Z1 split that file". Y13 X18 (Y13:662) still targets `packages/cloud-api/src/hubs.ts:15-17`.

13. **Built state of the channel in the cloud ideation.** CAC-I:29: "The channel, the computer record, placement, the waits: Specified by item 8 (steps W1 to W24); not built." SCC:10 says W1-W8 and W11 landed (later than CAC-I's writing).

14. **SCC header vs body.** SCC:10 lists W1-W8 and W11 as landed; the body also has "As built (W12)" (SCC:427) and "Built (W14-3)" (SCC:499).

15. **TSR header vs proof files.** TSR:10: "T1 to T19c have landed, except T17d." Proof files: t6 and t6b "in progress"; t17b "in progress ... 1a pending"; t17c "built" with "Pull requests: none yet". TSR §8 (TSR:1197) lists proof files only to T15 while the folder has t16-t20.

16. **`computer-local` and conformance.** TSR §7.2 table: `computer-local` "does not pass conformance yet (DOR-4902)". SCC:69 and :753: it "passes the shared runtime conformance suite with a faked guest" (DOR-4902).

17. **OpenCode and continuing a cut turn.** TSR §7.2: OpenCode `continuesInterruptedTurn: true` "flipped in T19b, measured". CAC:222: "OpenCode declares `continuesInterruptedTurn: false`, `services/runtimes/opencode/runtime-constants.ts:71`" so a cut run on a cloud computer continues nothing. (CAC code read at `c15bf6aa51`; T19b's PR is #4792.) Separately, SCC:569 says a forwarding runtime reports `continuesInterruptedTurn` `false` until measured over the wire.

18. **agent-computer-mvp status.** MAN says `superseded`; MVP-I says `validated`; MVP says `specified` and "implementation and acceptance pending"; MVP-IMPL says merge pending; no folder manifest; SCC describes `computer-local` as built. Nothing in the folder names what superseded it.

19. **Separate OS user naming.** GATE: Must on every non-Mac computer (GATE:210). MVP guest: `agent` (non-root) plus a separate desktop user (MVP-IMPL:41). SCC local sealed: adds `dorkos` for the computer side, separate from `agent` and `desktop` (SCC:757). CAC: fixed name `dorkos-agent` in the image recipe; L1a's `DORKOS_AGENT_RUN_AS` read only outside the agent-computer role (CAC:349). SCC SSH: "a dedicated user for the computer side and a second user for agent processes" (SCC:777). CAC H7 puts all of one person's agents under one user, so "each can read and change the others' workspaces" (CAC:385), while GATE says the separate user "is not a fence around what agents may do" (GATE:110), so these two are consistent with each other.

20. **Busy report cadence.** DAC/L1a: busy "on every turn start and end, plus a heartbeat" (V9, ~CAC:554). CAC: at once on change and every 5 minutes while busy, with the 30-minute bound for runs waiting on a person (CAC:203, :207).

21. **Wake for a team mention.** Parent C9: "a wake token for each paired computer". TEAM: a space wakes only a cloud home, "A space never wakes a Mac" (TEAM:157, :296).

22. **Mac home sleeping.** GATE:127 leaves "whether that is right" to part 6 of SCC-I; SCC picks keep-awake while a live run exists (SCC:789, :1108).
