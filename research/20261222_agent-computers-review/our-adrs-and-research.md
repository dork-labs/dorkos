# Agent computers: what our own ADRs, research and roadmap say

Read-only summary, made 2026-12-22 from the checkout pinned at `origin/main` in
`dorkos-worktrees/research-agent-computers-review`. No recommendations. Every quote is copied from the file
and line named. Paths are relative to the repo root.

Short names used for refs below:

| Short name | File                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------ |
| AT         | `contributing/architecture-target.md`                                                            |
| ADR-515    | `decisions/261124-150515-sequence-work-for-the-best-product-not-toward-dates.md`                 |
| ADR-516    | `decisions/261124-150516-space-side-and-computer-side-one-contract-two-entries.md`               |
| ADR-517    | `decisions/261124-150517-turns-survive-restarts-run-record-outbox-capped-recovery.md`            |
| ADR-518    | `decisions/261124-150518-every-agent-can-be-messaged-directly-one-send-capability.md`            |
| ADR-519    | `decisions/261124-150519-what-may-go-in-the-core-mini-apps-and-one-wake.md`                      |
| ADR-801    | `decisions/261124-152801-a-playbook-sets-how-agents-work-together.md`                            |
| ADR-115    | `decisions/261124-194115-your-mac-is-the-home-of-your-private-space.md`                          |
| ADR-808    | `decisions/261125-113808-an-agent-that-runs-in-the-cloud-has-its-home-in-the-cloud.md`           |
| ADR-705    | `decisions/261207-140705-where-things-live-and-run.md`                                           |
| R-0717     | `research/20260717_cloud-sandbox-workspace-provider.md` (dated 2026-07-17)                       |
| R-0721     | `research/20260721_vercel-sandbox-agent-execution.md` (dated 2026-07-21)                         |
| R-1006b    | `research/20261006_agent-computer-bootstrap-and-vendor-logins.md` (dated 2026-10-06)             |
| R-1006d    | `research/20261006_agent-linux-desktop.md` (dated 2026-10-06, with an update note of 2026-11-13) |
| R-1007     | `research/20261007_dorkos-runtime.md` (dated 2026-10-07)                                         |
| R-1121r    | `research/20261121_architecture-rebaseline.md` (dated 2026-11-21)                                |
| R-1121t    | `research/20261121_architecture-target-design.md` (dated 2026-11-21)                             |
| R-1124     | `research/20261124_architecture-direction-review.md` (dated 2026-11-24)                          |
| RM         | `meta/ROADMAP.md`                                                                                |
| AG         | `AGENTS.md`                                                                                      |
| PR6        | `meta/PRINCIPLES.md`                                                                             |

Coverage note: every file above was read in full except R-1121t (142 KB). For R-1121t I read the banners, the
principles, the spin-out table, the "What is coming" table and every line matching agent computer, headless,
computer side, sandbox, vendor names, `computer-local`, credential and role (grep), which is where it touches this
topic.

---

## 1. Vocabulary

### 1.1 Defined in the target guide's word table (AT:5-20)

| Word            | Definition as written                                                                                                                                                                                     | Ref   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Space side      | "The part of the server that holds a space's data and decides what an agent may do."                                                                                                                      | AT:7  |
| Computer side   | "The part that runs turns: runtimes, workspaces, terminals, the agent's browser."                                                                                                                         | AT:8  |
| The contract    | "The one set of operations between the two sides: start, stream and stop a turn, answer an ask, call a DorkOS tool, sync an agent, report status."                                                        | AT:9  |
| Entry           | "A way to start the program with one side, or both, switched on."                                                                                                                                         | AT:10 |
| Role            | "Today's word for which kind of server this is (a person's computer, a hub, an agent computer). It becomes 'which entries are on'."                                                                       | AT:11 |
| Headless DorkOS | "The computer side run alone, with no screen and no space data: what an agent computer runs."                                                                                                             | AT:12 |
| Turn port       | "The one door every space-side caller uses to start and watch a turn (DOR-5157). Built."                                                                                                                  | AT:13 |
| Run record      | "A small record DorkOS keeps per turn: status, attempt, the runtime chat it maps to (DOR-5159). Built."                                                                                                   | AT:14 |
| Outbox          | "Follow-up work saved in the same write as the turn, then carried out by a worker (DOR-5160). Built."                                                                                                     | AT:15 |
| Wake            | "The one durable way to wake a chat or an agent when something happens; today it wakes a chat. Built for DorkOS's own events; not for outside ones (epic DOR-5154; spec `specs/one-wake-and-watchers/`)." | AT:16 |
| Playbook        | "A setting of a space that says how its agents work together: words, rules (place, report, route) and defaults, held at the gate and the turn port (epic DOR-5156; spec `specs/playbooks/`). Not built."  | AT:17 |
| Kernel          | "One of four small groups of server code that features build on and that import no feature."                                                                                                              | AT:18 |
| Hub             | "The code's word for a person's own DorkOS in the cloud. The app says 'Private'."                                                                                                                         | AT:19 |
| `lan` in code   | network listener route/ingress value; "copy says 'network'."                                                                                                                                              | AT:20 |

"Agent computer" and "home" have no row of their own in AT's table. They are defined elsewhere:

### 1.2 The same words as the ADRs and research define them

- **Agent computer.**
  - ADR-516:38: "An agent computer runs the computer side only: that is the headless DorkOS."
  - ADR-705:25 (rule 1): "An agent computer runs the computer side only, sealed, with no account secrets."
  - AT:78 (place table): "An agent computer | off | on | The **headless DorkOS**; holds no space data".
  - AT:66 (Today): "The agent computer is the whole server with about a dozen startup branches switched off; nothing starts it (no image target, script or command)."
  - R-1006b:164 calls it the **box**: "the **box** is the agent's own computer. The **host** is the DorkOS server that owns it (the laptop locally, or a DorkOS Cloud machine). The **box helper** is a small DorkOS program baked into the box image. The **broker** runs on the host, outside the box, and is the box's only way out to the internet."
  - R-1006d:11 frames it as "every agent gets its own Linux desktop, and that desktop is the only computer it can reach."
- **Space side / computer side.** ADR-516:36: "**The space side** holds space data and decides what an agent may do. **The computer side** runs turns: runtimes, workspaces, terminals, the agent's browser and a small record of its runs." AT:70-71 expands: the computer side "holds execution state: runtimes, workspaces and worktrees, terminals, the agent's browser, running processes and a small record of its runs." Two kinds of state: ADR-705:26 (rule 2).
- **Contract.** ADR-516:37: "Start a turn, stream it, stop it, answer an ask, call a DorkOS tool, sync an agent, report status. It is the contract already designed for cloud agent computers." AT:142 calls it "seven verbs".
- **Turn port.** AT:225: "Every space-side caller starts, streams and stops a turn through one door. That door is the contract's in-process form."
- **Run record.** ADR-517:38: "One small record per turn: its id, status, attempt number, which runtime chat it maps to, its place in the queue, and the run it continues, if any. The words stay in the runtime's own transcript." AT:226 repeats it.
- **Outbox.** ADR-517:39: "When a turn is accepted, the work that must follow it (start the runtime, deliver a hand-off, report to a parent, wake a waiting chat, continue after a restart) is written in the same write as the state change, in an outbox. A worker with leases carries it out and reports the result back. 'Accepted' then means 'saved, with what comes next'."
- **Wake.** ADR-519:34: "'Wake this chat or this agent when X happens' is one durable capability: stored, safe across a restart (ADR 261124-150517), delivered through the normal turn path, and marked as outside words unless its owner said otherwise. ... Nothing else may start a turn from an outside event." AT:286 adds: "A beat is never woken from an outside source".
- **Playbook.** ADR-801:35-37: three parts (words, rules, defaults); "It is space data"; "DorkOS holds it, at two places. The gate ... and the turn port ... Never a runtime's own hooks: they differ by runtime and do not exist on another computer."
- **Home (of a private space).** ADR-115:42-44: "You have a computer running DorkOS: it is the home of your private space. ... You have none: your DorkOS in the cloud is the home. ... Your DorkOS in the cloud, when your computer is the home, is a way in." ADR-115:19: "'A computer of your own' means any computer you run DorkOS on yourself: a Mac today, and a server you host yourself." Current form: ADR-705:29 (rule 5).
- **Home (of an agent).** ADR-808:48: "An agent's **home** is the DorkOS that holds its space side: its record and rules, its memory, its schedules, its list of chats, and the tools DorkOS serves it." Current form: ADR-705:30 (rule 6).
- **Hub.** ADR-705:25 "(the hub, an internal word)"; ADR-705:28 (rule 4): "A hub runs the one program in hub role: the space side for one person, on the machine store. It runs no agents and holds no hosting supplier credentials."
- **Local sealed computer / `computer-local`.** AT:198: "a Lima VM, default off, `services/computers/` ... runs plain OpenCode in the guest, reached by a host-side OpenCode client ... and a tool bridge back". AT:202: target is "a computer whose agent happens to run in a VM on the same Mac, driven by the same forwarding runtime as a cloud computer."
- **Forwarding runtime.** AT:137: "The forwarding runtime on the space side | Built for reads (`services/core/hub-relay/forwarding-runtime/`, W8). It refuses to start, steer or stop a turn (`REMOTE_TURNS_USE_TURN_PORT`) until W15".

### 1.3 Words used with different meanings across these files

| Word     | Meaning A                                                                                  | Meaning B                                                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| home     | the DorkOS that holds a private space or an agent's space side (ADR-115:40-46, ADR-808:48) | the agent's persistent disk: "one persistent home volume ... holds the agent's files, git checkouts, Chromium profile and the runtime's own transcripts" (R-1006d:23); "for a moved agent, its home volume" (R-1006b:193) |
| host     | the DorkOS server that owns a box, laptop or Cloud machine (R-1006b:164)                   | a computer as a reference kind: "`dork:host:<id>`" (AT:203); also "shared host" = a server holding many members' spaces (ADR-705:31)                                                                                      |
| wake     | the one durable wake of a chat or agent (AT:16, ADR-519:34)                                | a sleeping cloud DorkOS waking up: "It runs no agents itself, and sleeps when idle; it wakes for the due work of the agents that live there" (RM:50)                                                                      |
| computer | "A computer is a record in a space" (ADR-516:39)                                           | a person's Mac, "a cloud agent computer or any machine you add" (PR6:72)                                                                                                                                                  |
| lease    | presence of a remote computer, "presence is a lease that must be renewed" (AT:145)         | an outbox worker lease (ADR-517:39); the active-runner lease, one computer per agent (RM:41, RM:57); a per-agent move lease with fencing epoch (R-1006d:216-217)                                                          |

---

## 2. What an agent computer is in our plan

### 2.1 What runs on it

- ADR-516:38: "An agent computer runs the computer side only: that is the headless DorkOS."
- AT:200 (Target): "The computer side is: runtimes, turn dispatch and streams, workspaces and worktrees, the terminal, the agent's browser, keep-awake, harness projection, the tool bridge client, a relay dialer and a small store with the run record. A **headless computer side** leaves out rooms, schedules, connections, mini app records, search, audit, sign-in pages and the client files. It is about 100,000 lines with OpenCode only, or about 175,000 with every runtime, out of about 750,000 in `apps/server/src`."
- R-1124:81: "It is the computer side: runtimes, turn dispatch, workspaces, the terminal, the agent's browser, keep-awake, the tool bridge client, a relay dialer and a small store. No rooms, schedules, connections, sign-in pages or client files."
- Which runtimes:
  - RM:55 (item 14): "on OpenCode first (Doe if the spike says yes; Claude Code and Codex later)."
  - RM:30 (item 4) and AT:367: "cloud agent computers run OpenCode or Doe."
  - RM:114 (demo-claim gate): "When each ships, say plainly: cloud agents run on OpenCode".
  - R-1121r:110: today's role is "agent credentials only, loopback bind, hub-owned writes refused, OpenCode only".
- The browser in the box: R-1006d:13 (update of 2026-11-13): "A cloud agent computer runs DorkOS, and DorkOS runs its own Agent browser layer there, the same one as on the person's computer. That way every browser safety rule ... applies in the cloud too. The person watches through a page stream (DOR-2667)."

### 2.2 What it holds, and what it never holds

- Holds execution state only. ADR-705:26 (rule 2): "Execution state (workspaces and worktrees, the runtimes' own transcripts and sign-ins, running processes) stays on the computer that runs turns."
- Holds no space data. AT:78: "holds no space data". ADR-516:53: "An agent computer loads about 100,000 to 175,000 lines, not the whole server, and holds no space data to steal." AT:347 (process table): "Lifetime and trust: another machine, holding no space data".
- No account secrets. ADR-705:25: "sealed, with no account secrets."
- Shared hosts hold no member keys. ADR-705:31 (rule 7): "A shared host never holds a member's credentials or a key to a member's computer. DorkOS's own shared hosts register no runtime, so they run no member's agent." Same rule in AG:77 and ADR-115:26.
- The hub that is the cloud agent's home holds no supplier credentials: ADR-705:28: "It runs no agents and holds no hosting supplier credentials."
- Trust facts across the wire: ADR-516:44 (now settled by ADR 261207-140706, ADR-516:46): "the computer needs a signed, read-only copy of the agent's rules"; ADR-516:46: "The signed copy travels by `rules.put` under a lease, and `agents.sync` is never read for trust."
- Vendor sign-ins inside the box (R-1006b, from vendor terms, not an ADR):
  - R-1006b:38: Claude subscription: "**Forbidden.** 'Developers may not collect, store, or intermediate Claude.ai credentials or session tokens.'" Verdict: "Each box signs in through Anthropic's own flow, inside the unmodified `claude` program. DorkOS never touches the token."
  - R-1006b:39: Anthropic API key: "**Allowed.** ... Best fit for boxes. Inject at the edge, never inside."
  - R-1006b:40: ChatGPT sign-in for Codex: "only **one live copy per login**: 'Do not share the same file across concurrent jobs or multiple machines.'"
  - R-1006b:43: Google Gemini CLI login: "**Forbidden.** ... Support Gemini only by API key or Vertex."
  - R-1006b:224: "**One sign-in per box, every time.** Never copy a login from one box to another, and never let two boxes share one."
  - R-1006b:201-202: "The box's only way out is the broker. ... The agent sees **placeholders** ... the broker swaps in the real key from the vault and records the use".
  - R-1006b:205 known limits: "a token that comes back in a response lands in the box in the clear; an agent can still read a password field after it is filled; once a vendor login lands in the box (`auth.json`, the `.claude` folder), anything in the box can read it".
  - R-1006b:243: "**Hosted subscription logins carry more terms risk** than local ones ... Until those are settled, default cloud boxes to the person's own API key."
  - R-1006b:72 and R-1007:311: Claude Code on DorkOS credits inside a box "needs a separate agreement with Anthropic".
  - R-1006d:250: "v1 defaults to an API key or credits for hosted boxes, with subscription sign-in offered only where the provider terms allow it."
  - RM:143 (open risk): "The design keeps sign-in the person's own, through each vendor's own flow, and DorkOS never carries a Claude login."

### 2.3 How it is started

- Today nothing starts it. AT:66: "nothing starts it (no image target, script or command)." R-1124:48 same. R-1121t:231: "The `agent-computer` role is built behind `DORKOS_SERVER_ROLE` with no Dockerfile target, script or CLI command that sets it."
- Target build steps (AT:208-213):
  1. "A computer entry that boots alone, held by a lint wall and a test that it imports nothing from the space side (DOR-5158). The lint wall is built ...; the entry and its test are not."
  2. "The spike: can the computer side run as its own long-lived process on a Mac, runtime by runtime?"
  3. "The agent computer becomes the computer entry, with an image target (DOR-2935, DOR-2939, DOR-2940)."
  4. "The computer record (built, `services/space-computers/`) and 'add a machine' (not built)".
- Cloud: RM:55 (item 14): "the headless computer side, started and stopped on demand. 'Works on: Cloud' is the default on the web, one per person by default". "Built: computers link to their home, and a sealed computer serves no person. To do: start and stop on demand, OpenCode, the first computer and DorkBot (DOR-2941 to DOR-2943)." AT:380 (step 14): "Cloud agent computers: the headless computer side, started and stopped on demand. Needs 8."
- Self-added: ADR-516:39: "Adding a machine is one command that installs the matching build on the far side, over SSH or over DorkOS's own tunnel with a sign-in." AT:204 same.
- Bootstrap design (research, not decided by an ADR): R-1006b:47-51, five steps. Step 1: "DorkOS makes a one-time **enrolment token** (single use, expires in 10 minutes) and hands it to the new box from outside: a seed file, an env var, or cloud-init." Step 2: "a small DorkOS helper inside the box makes its own keypair and trades the token for a **box certificate**". Lifetimes table R-1006b:230-236: enrolment token 10 minutes single use; box certificate about 24 hours, renewed at half-life; short-lived DorkOS token about 1 hour. R-1006b:240: "The same seven steps run locally and in DorkOS Cloud. Only the delivery truck in step 1 changes".
- Cloud contract today: R-1121r:113: "Cloud agent computer: assignment, link code, start and stop, gateway token | Planned, contract only | `packages/cloud-api/src/routes.ts:103-115`; DOR-2940 Backlog | No app code calls these routes".

### 2.4 How it is reached

- AT:106 (diagram): the cloud home reaches it by the "same contract, over the wire" with "version and features in the hello"; AT:107: a Mac reaches it by "add a machine over SSH or the tunnel".
- AT:144: "**The hello negotiates.** ... the hello carries a protocol version and a list of features, and each side uses only what both name. ... the protocol stays at version 1 and every new operation is a feature."
- AT:145: "**The pipe is for reach only.** Over SSH or the tunnel, the computer still checks who is calling and for which space. From remote-host practice: identity fails closed, no secrets in configuration, presence is a lease that must be renewed, at most one live instance, a stop is final and works when the agent is stuck."
- R-1124:83 (source of that list, from Buzz): "identity fails closed, no secrets in configuration, presence is a lease that must be renewed, at most one live instance, a stop is final, and the host ends itself when idle. Buzz has no way to stop a stuck agent from outside; DorkOS should."
- What is built on the wire (AT:134-138): chat operations "Built and tested at both ends, behind the `sessionRelay.enabled` experiment (default off)"; "`agents.sync` (put and remove), `computer.status`, the chat reads, `call.cancel` | Built at both ends (on a Mac, behind the `remoteComputers.enabled` experiment)"; "The rules copy (W10), `tools.list` and `tools.call` (W12), records (W14), turns (W15 to W17) | Not built. `turn.start` and the tool calls exist as schema only, in `packages/shared/src/session-relay-agent-computer.ts`".
- AT:140: "A Mac never uses any of it for its own runtimes: even a relayed request resolves the runtime in-process".

### 2.5 How it relates to a person's Mac

- AT:76: "A Mac (or any person's computer) | on | on | The contract runs in-process first, the wire second". AT:81: "A Mac can also be the home other computers attach to, with no cloud."
- ADR-808:57 (rule 8): "**A machine you add yourself attaches to the home you added it from.** Rule 2 is about the agent computers DorkOS Cloud runs. A server you link to your Mac is one of your Mac's computers, and an agent on it lives on your Mac."
- ADR-808:58 (rule 9): "**Living in the same private space gives an agent nothing on another home.** An agent in the cloud uses the connections kept in your DorkOS in the cloud. Nothing is copied to it from your Mac unless you add it there yourself."
- The local sealed computer is the Mac-side form of the same thing. ADR-516:22: "the local sealed computer stands as built, with its sealing rules. It forwards OpenCode's own protocol for now and moves onto the contract below." AT:212: "`computer-local` moves onto the contract (DOR-5167). It already passes conformance (DOR-4902)."
- AT:126: "What an agent in the cloud may do on the person's Mac, which sign-ins and connections it can use, and how the app on a Mac reaches it are not part of the contract over the wire: they belong to the design item 'two homes working together' (ADR `261125-113808`, amended 2026-12-07)."

### 2.6 How it relates to the cloud

- ADR-808:51 (rule 2): "**An agent that runs on a cloud agent computer lives in your DorkOS in the cloud.** It keeps working when your Mac is off, asleep or offline: it can be sent a message, call its tools and wake on its schedule."
- ADR-808:52 (rule 3): "**You may choose the cloud as an agent's home for good.**"
- ADR-808:53 (rule 4): "**One home for each agent, and no back and forth.** An agent does not move when a computer goes off or comes back on. Moving an agent from one home to another is a deliberate move of that whole agent, never two copies that drift."
- ADR-808:55 (rule 6): "**The cloud holds only what lives there.** ... It never holds a copy of an agent that lives on your computer."
- ADR-808:71 (Negative): "The chats, memory and rules of an agent that lives in the cloud are held by a hosted service. That is the person's choice, so the app has to say so at the moment they make it."
- ADR-808:73: "A DorkOS in the cloud that holds an agent with a schedule cannot simply sleep when idle. It has to wake for that agent's next run."
- AT:77: "A cloud home (the hub) | on | off | Runs no agents; reaches its computers over the wire".
- RM:50: the cloud DorkOS "runs no agents itself, and sleeps when idle; it wakes for the due work of the agents that live there (spec `your-dorkos-on-the-web` §5.4)."
- RM:62: "Cloud agent computers are item 14; a person pays for their hours and disk with credits." RM:55: "DorkBot for web-only people lives on one, which needs a card, and onboarding says so."
- RM:114: "DorkOS can technically read cloud agents' data."

### 2.7 Turns on an agent computer

- ADR-517:41: "After a restart, work tied to a dead process is dropped, never replayed ... A turn continues only where its runtime can resume. It continues at most three times in a row. A turn that a person stopped, or that is waiting on a person, is never continued."
- ADR-517:42: the own-process spike "does not remove [restarts], so everything above ships either way."
- ADR-517:28: "If the computer side becomes its own process on the same data folder, [ADR 260726-234122] is amended to say which process owns what."
- R-1121r:157 (risk 1, before the ADRs): "Two servers can run one agent's beats or turns with no lease. ... The relay and cloud agents put two servers in the path of one agent for the first time." RM:41: "The active-runner lease (one computer runs an agent at a time) lands here too (DOR-2874, see item 16)."

---

## 3. Rules a reviewer must respect

### 3.1 One program, one release

- ADR-705:25 (rule 1): "**One program, one release.** It runs as a space side, a computer side, or both (ADR `261124-150516`)."
- ADR-516:38: "**One program, two entries.** A Mac runs both sides. A person's DorkOS in the cloud runs the space side only. An agent computer runs the computer side only".
- AT:32: "DorkOS stays one program with one release."
- AG:91: "**Two sides, one contract** (ADR `261124-150516`). One program, one release."
- Rejected alternative, ADR-516:67: "**Keep the agent computer as the full server in a sealed role.** Rejected: it ships every feature and dependency to the least trusted machine, and it leaves two ways to run a turn." Listed as retired in AT:408.
- Rejected alternative, ADR-516:69: "**Extract a `core` package and keep one entry.** Rejected: a package boundary without a second entry would not prove the computer side can run alone."
- The process rule, ADR-516:41: "Only for a different lifetime (the computer side, a one-shot job) or a different trust level (the space server, a sandboxed mini app, a holder of someone else's credentials). Never for a feature". AG:102: "No new service or process unless its lifetime or trust level differs." AT:341-354 lists qualifying processes, including "The headless computer on an agent computer | Lifetime and trust" and "A holder of someone else's credentials | Trust".
- The wire is the exception to "breaking changes land at once": ADR-516:21: that rule "does not cover the contract between two computers, where the caller is another machine on another version: that wire negotiates".

### 3.2 Local first

- PR6:65: "## 6. Local first, cloud optional". PR6:71: "Running DorkOS on your own computer is a one-person space. It is free forever, with no required account or fee." PR6:75: "DorkOS Cloud is an optional layer on top. The app talks to it only through the public contract in `packages/cloud-api`, and never depends on the private side."
- ADR-115:36: "The principles say a founder's agents, tools and data stay theirs, and that DorkOS is local first with the cloud as an option."
- ADR-115:54: "A person with a Mac can use DorkOS fully with no cloud at all, and add the cloud later without moving anything."
- ADR-115:67 (rejected alternative, cloud always home): "it makes a paid, hosted service the keeper of every founder's private data, against 'ownership' and 'local first, cloud optional'."
- PR6:74: "Anything made locally can be pushed to another DorkOS ... Only one place runs an agent at a time."
- R-0717:37 (the July verdict leaned on this): "Cloud sandboxes send source code and credentials off the machine — a local-first / privacy violation."

### 3.3 No member credentials on a shared host

- ADR-705:31 (rule 7): "**Shared hosts hold no keys to you.** A shared host never holds a member's credentials or a key to a member's computer. DorkOS's own shared hosts register no runtime, so they run no member's agent. Servers connect only by pairing."
- AT:79: "shared hosts hold no member's credentials or computer keys". AT:348: "The space server | Trust: serves strangers, holds no member's credentials".
- AG:77: "A shared host never holds a member's credentials or a key to a member's computer."
- PR6:73: "A shared space never holds your credentials or a key to your computers."
- ADR-705:25: agent computer "sealed, with no account secrets"; ADR-705:28: hub "holds no hosting supplier credentials".

### 3.4 Runtime SDK stays in its adapter folder

- AG:133 (Hard Rule 2): "**Each runtime SDK stays in its adapter dir** under `services/runtimes/`." (rides `lint`, AG:129-131).
- ADR-516:26: builds on "ADR-0089 (each runtime SDK stays inside its adapter: the model for the computer entry's lint wall)".
- R-1007:234: a new runtime's "engine imports confined there by ESLint (Hard Rule 2 pattern)".
- R-0717:76 and R-0721:130: a remote/sandbox runtime "would live under `services/runtimes/`, pass the `runtimeConformance` suite, and treat the sandbox as its execution substrate."
- Conformance: AG (Architecture): "Every runtime passes `runtimeConformance`". AT:198: `computer-local` "passes the shared conformance suite (... DOR-4902)".

### 3.5 The import walls

- The space server wall. AG:77: "The import wall between them (`apps/server/eslint-rules/space-boundary.js`) stays." AT:160: "An import wall keeps `services/spaces` apart from the whole rest of the server, both ways".
- The four walls built today, AT:179: "the space server's wall (`space-boundary.js`); the `services/*` import boundary, whose list of allowed pairs may only shrink (`import-boundary.js`, DOR-4924); the computer wall, which counts each computer-side file's imports from the space side against a baseline that may only fall (`computer-wall.js`, DOR-5158); and the turn port's ratchet (`turn-port-boundary.js`)."
- Not built, AT:180: "the computer entry and its import-graph test, which refuses any space-side import (DOR-5158)."
- Size of the cut, ADR-516:60: "About 470 imports cross from the computer side to the space side today and about 320 the other way." R-1124:51: "151 of the 470 are one thing: the DorkOS tool server sits inside the Claude Code runtime".
- The freeze, AG:103 (rule 4): "Architecture work leaves the space server's code alone (`services/spaces`, `apps/space`, the community wire, `spaces/migrate.ts`) until the Community Space has opened and its opening checks are green." ADR-515:50 ties the freeze to that event.

### 3.6 No dates

- ADR-515:43: "We will sequence work by what gives the best product, and do it as fast as we can. We will not plan, rank or describe work by a date or by 'the launch'."
- ADR-515:45-46: "**One ordered list.** ... **A milestone is an outcome.** ... It has no date."
- ADR-515:48: "**Dates that stay.** A real outside deadline (a certificate that expires, a vendor that shuts something off, a law) keeps its date ... Decision records and dated research are not rewritten."
- ADR-515:31: "The 'at launch' and 'after launch' order in rule 7 of 261015-042933 (which runtimes a cloud agent computer runs first) is retired as a date; the order itself stands."
- AG:101: "Never plan, rank or write work by a date or a launch (ADR `261124-150515`)."
- AT:404-405 retired list: "Launch dates, dated soft launches, 'launch scope', 'pre-launch'"; "'Before launch' or 'after launch' as the reason for an order".

### 3.7 Two further rules that bear on agent computers

- The core test, ADR-519:32: "A feature goes in the core only if at least one is true: the core itself acts on it; only the core can see what it needs; a mini app cannot do it correctly even with care." AG:100 adds: "A PR that adds a folder under `apps/server/src/services/` answers the three questions in its body".
- Playbook rules are not held in a runtime's hooks, ADR-801:37 and ADR-801:65: "**Enforce with each runtime's hooks.** Rejected: four runtimes, four hook systems, two of them with none, and no hooks on another computer."
- Claims, ADR-515:47: "**Claims follow what is built.** The demo-claim gate stands: nothing unbuilt is ever said to work."

---

## 4. Earlier research on outside sandbox providers

### 4.1 R-0717, 2026-07-17: "Cloud-Sandbox WorkspaceProvider"

Question: add a Vercel Sandbox / E2B / Daytona / Fly style provider beside the `worktree` and `clone` workspace providers?

- **Verdict: DEFER.** R-0717:149: "**DEFER** (consistent with the v1 spec, which already parks `container`/`remote` under DOR-87). Do **not** add a cloud-sandbox `WorkspaceProvider`."
- **Main reason is structural.** R-0717:27: "**the `WorkspaceProvider` port is the wrong seam for a remote sandbox** — it hands back a local filesystem `path` that becomes `session.cwd` for a runtime that executes on the DorkOS host". R-0717:78: "if DorkOS ever wants cloud execution, the entry point is a **`remote`/`sandbox` AgentRuntime**, with Daytona/Vercel Sandbox/E2B as the substrate".
- **Cost table (Kai scenario: 10 agents x 2 h/day x 20 days = 400 agent-hours/month, 2 vCPU / 4 GB), R-0717:84-91:**

| Provider       | Est. monthly | Notes from the table                                              |
| -------------- | ------------ | ----------------------------------------------------------------- |
| Local worktree | $0           | baseline                                                          |
| Vercel Sandbox | ~$40-75      | $0.128/vCPU-hr active CPU only; $0.0212/GB-hr memory; `iad1`-only |
| Daytona        | ~$66         | no monthly base; $200 credit; fastest cold start (~90 ms)         |
| Fly Sprites    | ~$126        | $0.07/CPU-hr, $0.04375/GB-hr                                      |
| Modal          | ~$95         | "function-oriented, weak git-workflow fit"                        |
| E2B            | ~$216        | $150/mo Pro base dominates; Hobby caps sessions at 1 h            |

- R-0717:137: Daytona, Fly and Modal rates are "from a third-party comparison table (Northflank) ... treat within ±20%". R-0717:138: the 15% active-CPU figure "is my assumption, not measured".
- **Cold start**, R-0717:41: Firecracker "~125–200 ms", Daytona ~90 ms, E2B ~150 ms; "Vercel Sandbox reports successful creation _before_ the microVM finishes booting, so the first `runCommand` absorbs up to ~33 s of hidden boot". "The durable cost is moving the repo in and changes out".
- **Privacy**, R-0717:102: "Secrets leave the machine. ... This directly contradicts the local-first vision and is a **hard blocker for Lil** and a **material trust cost for Priya**." R-0717:103: "Vercel Sandbox is single-region `iad1`."
- **Expiry**, R-0717:105: E2B "**deleted after 30 days paused**"; Vercel snapshots "**expire 30 days after last use**".
- **Images**, R-0717:39: "Custom-image management is a standing maintenance tax".
- **Narrow value**, R-0717:43: "(a) running _untrusted_ agent-generated code isolated from your machine; (b) parallelism beyond one laptop; (c) ephemeral public preview URLs".
- **Flip conditions**, R-0717:153-157: "1. A concrete product decision to offer **hosted execution** (agents that run while the laptop is closed / a cloud tier) — at which point build it as a **`remote` AgentRuntime under `services/runtimes/`**, with Daytona (best value, fastest cold start) or Vercel Sandbox (best idle-CPU economics) as the substrate"; "2. A validated need to run **untrusted agent-generated code**"; "3. **BYO-key billing** to keep DorkOS off the COGS hook, plus a resolved credential/secrets story".
- **Not built:** a cloud-sandbox `WorkspaceProvider`.

### 4.2 R-0721, 2026-07-21: "Vercel Sandbox as an Agent Execution Environment (DOR-326)"

- **Verdict:** R-0721:136: "**PASS on Vercel Sandbox as a `WorkspaceProvider` — this is not a close call and both prior and current research agree.**" R-0721:138: "**PILOT is defensible only for a narrowly scoped, different question: a `remote` `AgentRuntime` for unattended/headless agent execution — not for DorkOS's interactive cockpit sessions.**" R-0721:140: "**Do not pursue this for DOR-326's implied general case**".
- **New findings over R-0717:**
  - R-0721:35: persistent sandboxes now GA and default: "every `Sandbox.create()` is persistent unless you pass `persistent: false`"; `snapshotExpiration` default 30 days, configurable.
  - R-0721:37: Drives (private beta): up to 1 TiB, no expiry, free in beta, "currently **single reader, single writer**".
  - R-0721:39: custom images via `vcr.vercel.com`; "**Vercel Sandbox does not run the image's `ENTRYPOINT`/`CMD`**".
  - R-0721:41: OIDC only for Vercel-hosted callers; DorkOS would need "a long-lived `VERCEL_TOKEN` scoped to a team ... it reintroduces the 'credentials leave the machine boundary' concern".
  - R-0721:43: "**there is no documented stdin-write or PTY API.** ... **This is the sharpest fit gap for DorkOS specifically.**" Vercel's reference pattern "runs the **entire agent loop headless inside the sandbox** ... with no human-in-the-loop approval step".
  - R-0721:45 limits: "default timeout is 5 minutes"; "max runtime **45 min on Hobby / 24 h on Pro+**"; "max concurrent sandboxes 10 (Hobby) / 2,000 (Pro+)"; "max 8 vCPU / 16 GB on Pro"; "32 GB ephemeral NVMe disk"; `iad1`-only; cost "~$40–75/month" for Kai.
  - R-0721:87: persistent default + Drives mean the sandbox "would functionally become a second, cloud-resident copy of the user's working tree".
- **Comparison table**, R-0721:95-102 (carried from R-0717, spot-checked): Daytona ~$66, E2B ~$216 (base-dominated), Fly Machines/Sprites ~$126 ("$5 new-account trial credit (2026, down from prior free tier)"), Modal ~$95 ("$30/mo Starter or $250/mo Team").
- **If a pilot runs**, R-0721:144-146: "A spike implementing a **headless `remote` `AgentRuntime`** ... in auto-approve mode"; "a **single, opt-in, explicitly-labeled 'cloud' mode** — never the default — with a BYO `VERCEL_TOKEN`"; interactive approval "out of scope for v1".
- **Gaps it names**, R-0721:153: the no-stdin finding "should be spiked directly against `@vercel/sandbox` before treating ... as certain."
- **Not built:** Vercel Sandbox as a workspace provider; the general case of agents in Vercel Sandbox.

### 4.3 R-1006d, 2026-10-06: "Every agent gets its own Linux desktop"

Question: the founder's decision that "every agent gets its own Linux desktop, and that desktop is the only computer it can reach ... Local use must be free. An agent can move from the laptop to a cloud or self-hosted instance and back." (R-1006d:11)

- **Reverses R-0717's deferral.** R-1006d:46: "That deferral now has to be reversed. Its local-first and privacy objections are answered here by making the box _local by default_." R-1006d:47 on R-0721: Vercel Sandbox "is not a fit as a foundation."
- **Core design**, R-1006d:21-25: runtime runs inside the box; "The box is an OCI image plus one persistent home volume"; "The DorkOS server stays the control plane and the box is the execution plane"; "A move is cold, at a turn boundary: files move, processes do not."
- **Cloud host verdict**, R-1006d:37: "run the _same self-host server_ (Hono server + Podman + gVisor) on plain arm64 and amd64 VMs (for example Hetzner CAX/CX). Graduate to Kata or Firecracker, or Kubernetes `agent-sandbox`, for multi-tenant density later. Fly Sprites and E2B are optional burst backends, not the foundation."
- **Cloud host table**, R-1006d:166-174:
  - Self-host VPS with Podman: Hetzner "CAX21 €10.49/mo, CAX31 €20.99, CX33 €8.49, CX43 €15.99 **[verified prices]**"; "2–3 desktops on CAX21, ~6 on CAX31".
  - Fly Machines: performance-2x 4 GB "**$0.0917/hr** (~$66/mo always on)"; "**amd64 only.**"; suspend only for "≤ 2 GB memory and no swap".
  - Fly Sprites: "✗ **No custom image.**"; CPU $0.0385/CPU-hr, memory $0.021875/GB-hr; "breaks 'the same image everywhere' ... Use only as an optional backend."
  - E2B: $0.0504/vCPU-hr + $0.0162/GiB-hr (~$0.17/hr for 2/4); "Pro $150/mo base"; "Self-host infra is heavy."
  - Docker Cloud Sandboxes: "Small 2 vCPU/4 GiB **$0.14/hr**"; "**24 h max session**"; "Closed; the 24 h cap is bad for long-lived agents. Competitor."
  - Daytona: "Closed source since June 2026. Hosted backend at most."
  - Kubernetes `agent-sandbox`: "The right target once DorkOS Cloud needs multi-tenant scale. Apache-2.0."
- **Licence verdicts**, R-1006d:78: "Hard no: Kasm CE (non-commercial), Cua Spaces (FSL), Daytona/Nightona and the AGPL Cua perception packages as dependencies." R-1006d:70: Daytona "**Avoid as a dependency.** Usable only as a paid hosted backend." R-1006d:76: Docker Sandboxes (`sbx`) "**The closest prior art for the move and credential design.** It is also a competitor."
- **Local runners**, R-1006d:115-116: Docker Desktop and OrbStack "**Cannot be required.**" (paid for companies). Recommended `BoxRunner` port (R-1006d:125-132): Linux rootless Podman; macOS bundled Lima VM with Podman, Apple Containerization on macOS 26+; Windows `wsl --import` with Podman.
- **Resource numbers**, R-1006d:148-152 (all marked unverified): "~1.5 GB for a typical active desktop, ~0.5 GB for an idle one"; "hard cgroup cap of 4 GB per box"; "16 GB Mac ... **2–3 active desktops at once**"; "Kai's '10 agents' on 16 GB is **not** concurrently possible as full desktops."
- **Isolation**, R-1006d:243: "**Cloud multi-tenant:** a minimum of gVisor, preferably Kata or Firecracker. Never plain containers between different customers." gVisor "<1% overhead" for 70% of apps, I/O 10-30% slower (R-1006d:237); Firecracker "~125 ms boot and <5 MiB overhead; Kata 1–3 s and 50–100 MB" (R-1006d:238).
- **Egress and secrets**, R-1006d:245: "route all box traffic through a host-side proxy with a domain allowlist ... Default to Balanced. Block the cloud metadata IP (169.254.169.254)". R-1006d:249: base-URL injection of keys.
- **Moves**, R-1006d:178: "**Do not use CRIU / `podman container checkpoint` for user-facing moves**". R-1006d:216: a per-agent "**lease record**: `{agentId, holderInstanceId, epoch, arch, imageDigest, homeSnapshotId, state}`". R-1006d:196: "**Pin a box's architecture for life.**" Transfer of a 10 GB home on 20 Mbps upload "~67 min" (R-1006d:206).
- **Runtime placement as written then**, R-1006d:264: "**The SDK driver stays on the DorkOS host. The CLI process runs in the box over an exec stdio pipe.** This keeps all DorkOS policy ... in the server, and needs no 'DorkOS inside the box'." (See section 6: later decisions changed this.)
- **Browser update**, R-1006d:13 (2026-11-13): Playwright MCP in the box "is no longer the plan. A cloud agent computer runs DorkOS, and DorkOS runs its own Agent browser layer there".
- **Prior-art conclusion**, R-1006d:269: Docker sbx, Cua Spaces and Fly Sprites "all landed on the same shape in 2026. DorkOS's difference has to be: **open source, local and free by default, multi-runtime, one move path between your own instances**, not the box itself."
- **Not chosen as foundation:** Fly Sprites, E2B (optional burst only), Daytona (closed), Docker Cloud Sandboxes (closed, 24 h cap), Vercel Sandbox (R-1006d:47), Kasm, Cua Spaces, linuxserver images as a base (GPL-3, "no authentication" by default, R-1006d:60).

### 4.4 R-1006b, 2026-10-06: "Agent computers: vendor login rules, zero-touch bootstrap, and the OpenAI sign-in program"

- About providers, this file compares bootstrap and credential patterns, not hosting. R-1006b:145: Docker Sandboxes, Vercel Sandbox, Cloudflare Sandbox, Infisical Agent Vault and iron-proxy all inject the real key from a proxy outside the box: "'The real credential stays on the host ... the sandbox sees only a sentinel value' (Docker). This is our 'use, don't read'." R-1006b:142: Fly.io "A local socket inside the box that hands out short-lived tokens is a clean API." R-1006b:151: "E2B, Modal and Daytona pass env vars straight into the box, visible to the agent. We found no shipped credential proxy for them".
- Prior art it copies: Kubernetes bootstrap tokens ("The exact shape we want", R-1006b:138), SPIRE join tokens (R-1006b:140), Vault response wrapping (R-1006b:144), Claude Code on the web ("Your GitHub credentials ... never enter a session's VM", R-1006b:146), Codex cloud setup-only secrets (R-1006b:148), RFC 8628 device code (R-1006b:149).
- What DorkOS already had then (R-1006b:155-160): device code for Cloud linking, delegated vendor login ("DorkOS never reimplements a vendor's OAuth"), a dormant egress broker, base-URL credits routing, Codex host-owned token refresh, per-account `CLAUDE_CONFIG_DIR`/`CODEX_HOME`.
- OpenAI program, R-1006b:275: "**DorkOS Cloud and hosted agent computers:** Door 2. 'Remotely hosted' is explicit." R-1006b:291: "**Door 2 only when DorkOS Cloud hosts agent computers.** ... Sending it is Dorian's call".
- Decided NOT to do: R-1006b:117: a DorkOS vault holding a Claude subscription login: "Forbidden. Do not build it." R-1006b:83: "That confirms the competitive analysis: drop the sign-in drive." R-1006b:285: do not copy OpenAI's DevKit code ("Noncommercial License"). R-1006b:57: "Dorian decided on 2026-10-06 not to contact OpenAI." R-1006b:297: "Dorian has decided not to ask [Anthropic] for now; default cloud boxes to the person's own API key."

### 4.5 R-1007, 2026-10-07: "The DorkOS runtime"

- Not a sandbox comparison; it picks the engine for Doe and evaluates Vercel's agent framework.
- **Engine verdict**, R-1007:35: "Build the DorkOS runtime on **Pi's two library layers, `@earendil-works/pi-ai` and `@earendil-works/pi-agent-core` (MIT, version 1.0.4)** ... The runner-up is the **Vercel AI SDK** (Apache-2.0)". Ranking at R-1007:187: "**Ranking: 1. Pi core, 2. Vercel AI SDK (with our own loop), 3. Eve.**"
- **Vercel Eve verdict**, R-1007:187: "it is an application framework that wants to own the server, the session store, the channels and the schedules, and DorkOS already is those things. It cannot run inside our server ... it does not work in real project folders, and it is a fast-moving preview under Vercel's beta terms." R-1007:174: Eve self-hosted can use "Docker, microsandbox or `just-bash` instead of Vercel Sandbox". R-1007:182: Eve agents "work inside the sandbox's workspace, not in a folder on the person's own computer" ("A gap").
- **Claude Agent SDK** ruled out as the DorkOS-paid runtime, R-1007:128: "So DorkOS cannot be the payer for an Agent SDK runtime either. ... **Ruled out** as the DorkOS runtime."
- **Cloud agents link**, R-1007:247: "**Server use later:** nothing in Pi core is tied to a desktop. The same adapter runs inside a cloud agent's server, which is the path to 'cloud agents' after launch." R-1007:284: "Not before launch: the per-turn router, cloud-hosted agents".
- **Terms**, R-1007:311: "DorkOS paying for Claude Code usage on a person's behalf is what the second condition forbids, unless Anthropic agrees otherwise." R-1007:342 decision 2 (recommended A): "switch it off now ... Claude Code then runs only on the person's own sign-in or key."
- **Credential risk on any box**, R-1007:62: "the long-lived link credential that mints those tokens (`cloud.instanceToken` ...) sits in `~/.dork/config.json`, which any shell command the agent runs can read."
- Sizes: "about 15,000 to 21,000 lines of product code plus a similar amount of tests, roughly **5 to 6 weeks**" (R-1007:35); dates in this file are retired as plan by ADR-515.

### 4.6 R-1121r, 2026-11-21 and R-1121t, 2026-11-21

- R-1121r:108-114, the agent-computer role then: role-gated, "OpenCode only", "No hub forwards work to one yet"; `computer-local` "No conformance suite covers `computer-local`; Apple Silicon only" (since fixed: AT:198, DOR-4902); "Works on", the hub's tool bridge, the forwarding runtime: "Planned"; cloud agent computer: "Planned, contract only ... No app code calls these routes"; DorkBot on a cloud computer, credits run out, export/import: "Planned".
- R-1121r:157-158 risks 1 and 2: no lease between two servers; "an agent computer that Cloud stops will exercise shutdown far more often than a Mac does."
- R-1121t:241 (S5): "Each role gets an entry: a Dockerfile target and a documented command for `agent-computer`." R-1121t:388: agent computers need "a role policy with an entry per role; a turns domain with a transport-independent lock (DOR-2346); a tools kernel the bridge can call". R-1121t:397: "Linux (agent computer guest only)".
- No sandbox vendor is evaluated in either November file.

### 4.7 R-1124, 2026-11-24: direction review (evidence for ADRs 515 to 519 and 801)

- Outside systems reviewed: Herdr, Block's Buzz, T3 Code (R-1124:28-30). Not sandbox vendors.
- R-1124:36: "**Split by lifetime and by trust. Never by feature.**"
- R-1124:48-49: agent computer today "still loads every runtime SDK, `node-pty`, `better-sqlite3` and the full module graph"; computer side alone ~100,000 / ~175,000 lines.
- R-1124:105: "Two pipes, one feature: SSH for developers (one command that installs the matching build on the far side), DorkOS's tunnel with a sign-in for founders."
- R-1124:107: "T3 Code has each client connect straight to every machine. DorkOS differs on purpose: the space holds an agent's identity and rules, so the space is where computers attach."
- R-1124:159: "The hardest open question is the permission gate across the wire" (settled since by ADR 261207-140706, ADR-516:46).

### 4.8 One-line summary of provider verdicts across the files

| Provider                                  | Verdict and file                                                                                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel Sandbox                            | DEFER as workspace provider (R-0717:149); PASS as workspace provider, pilot only as headless remote runtime (R-0721:136-138); "not a fit as a foundation" (R-1006d:47) |
| Daytona                                   | "best microVM value" (R-0717:96); then "Closed source since June 2026 ... Avoid as a dependency" (R-1006d:70, 173)                                                     |
| E2B                                       | "$150/mo base dominates" (R-0717:97); optional burst backend only (R-1006d:37); env vars visible to agent (R-1006b:151)                                                |
| Fly Machines                              | amd64 only, ~$66/mo always on (R-1006d:169)                                                                                                                            |
| Fly Sprites                               | no custom image; optional backend only (R-1006d:170)                                                                                                                   |
| Modal                                     | "weak git-workflow fit" (R-0717:90); env vars visible (R-1006b:151)                                                                                                    |
| Docker Sandboxes / Cloud Sandboxes        | closest prior art and a competitor; closed; 24 h cap (R-1006d:76, 172)                                                                                                 |
| Cloudflare Sandbox                        | cited only as a credential-proxy example (R-1006b:145)                                                                                                                 |
| Kubernetes agent-sandbox                  | right target for multi-tenant scale later (R-1006d:174)                                                                                                                |
| Self-host VPS (Hetzner) + Podman + gVisor | the reference design for the cloud host (R-1006d:37, 168, 282)                                                                                                         |
| Kasm, Cua Spaces, linuxserver images      | licence or auth traps, avoid as base (R-1006d:60-68, 78)                                                                                                               |
| Vercel Eve                                | third behind Pi core and AI SDK; borrow ideas only (R-1007:187)                                                                                                        |

---

## 5. ROADMAP

### 5.1 Where agent computers sit in the ordered list

- **Now (items 1 to 4).** Item 4 (RM:30): "**Codex, OpenCode and Doe work like Claude Code.** Why now: the computer side must treat every runtime alike, and cloud agent computers run OpenCode or Doe."
- **Item 5** (RM:38): turns survive restarts. Needs 1 and 2.
- **Item 6** (RM:39): "**A computer side that starts alone** ... the DorkOS tool server leaves the Claude Code runtime's folder, and a computer entry gets a lint wall. Needs 5, because the turn port is the seam."
- **Item 7** (RM:40): "**The own-process test** (DOR-5162) ... Needs 6."
- **Item 8** (RM:41): "**The contract over the wire** (DOR-5163 to DOR-5170 ...): sync an agent, start a turn, call a tool, report status; the design for the permission gate across the wire ...; a computer as a record in a space; adding a machine over SSH or the tunnel; the local sealed computer on the same contract. The active-runner lease (one computer runs an agent at a time) lands here too ... Needs 6. Unlocks 13 and 14. State: Building. Built: the wire handshake behind an off switch, the computer record, and a Mac as home over SSH or a VM. To do: sync, turns and tools over the wire, the gate, and the lease."
- **Item 13** (RM:49-54): your DorkOS on the web. Needs 8 and DorkOS Cloud's half.
- **Item 14** (RM:55): "**Cloud agent computers** (spec `specs/cloud-agent-computers/`): the headless computer side, started and stopped on demand. 'Works on: Cloud' is the default on the web, one per person by default, on OpenCode first (Doe if the spike says yes; Claude Code and Codex later). DorkBot for web-only people lives on one, which needs a card, and onboarding says so. Needs 8. DOR-2932 (steps DOR-2939 to DOR-2943). State: Building. Built: computers link to their home, and a sealed computer serves no person. To do: start and stop on demand, OpenCode, the first computer and DorkBot (DOR-2941 to DOR-2943)."
- So cloud agent computers are item 14 of 19, after items 5, 6 and 8 (needs 8, which needs 6, which needs 5). AT:380 (build order step 14) matches: "Needs 8."
- **Item 16** (RM:57): "The active-runner lease lands with item 8."
- **RM:62**: "Cloud agent computers are item 14; a person pays for their hours and disk with credits."
- **Later** (RM:72): "Agents with their own sealed computer on a Mac, behind a flag, and moving them to another DorkOS (no live ticket: DOR-2748 was closed as a duplicate of DOR-2940 ...)".

### 5.2 What the demo-claim gate says about this area

- **Built today** (RM:82-102): nothing about agent computers, cloud agents, the space/computer split or turns surviving restarts is listed. Related built claims: "Agents running on Claude Code, Codex or OpenCode. A docs fact, not a headline." (RM:91); "DorkOS Cloud today: accounts, remote access and credits. Never name prices or plans." (RM:96).
- **Next: being built, not built yet** (RM:114): "**Everything is a space** (ADR `261015-042933`): your own DorkOS on the web, the private space, cloud agent computers, your Mac's agents from the web, team spaces, one inbox and search across spaces. Say they are coming. When each ships, say plainly: cloud agents run on OpenCode; chats with your Mac's agents from the web pass through your own DorkOS in the cloud; DorkOS can technically read cloud agents' data."
- **Later: planned, never claimed as working** (RM:132-133): "Agents with their own sealed computer on a Mac, and shared drives." "Pushing to another DorkOS."
- **Open risks** (RM:143-148): vendor terms decide subscription sign-in use and "whether DorkOS may pay for model use inside hosted computers"; "**Laptop memory.** Each running agent desktop takes about 1.5 GB, so a 16 GB Mac runs about two or three at once."; "**Agents can still read filled-in passwords.** An agent that controls its own computer can read a password field after it is filled in."
- PR6:69 status line: "Your own DorkOS in the cloud, cloud agent computers and team spaces are not built yet".

---

## 6. Open questions, contradictions and gaps noticed

Facts only; each item names both sides.

1. **"Home" means two things.** The ADRs use home for the DorkOS that holds a private space or an agent's space side (ADR-115:40-46, ADR-808:48). R-1006d uses "home" for the agent's persistent volume (R-1006d:23, 216) and R-1006b:193 for "its home volume". AT's word table (AT:5-20) has no row for "home" or "agent computer", though AT:42 names "The home's end of the wire" in code.
2. **Where a cloud agent's home is.** ADR-808:51 and ADR-705:30: it lives "in your DorkOS in the cloud" (the hub, which "runs no agents", ADR-705:28). PR6:73 reads: "An agent that runs on a cloud agent computer has its home there, and it wakes for that agent's work." "There" can be read as the agent computer, which ADR-705:25 says holds no space data.
3. **One computer per agent or per person.** R-1006d:11 and R-1006b:168 ("Give this agent its own computer") design one box per agent. RM:55: "one per person by default". ADR-808 does not fix the count.
4. **Which runtimes a cloud agent computer runs.** RM:55: "OpenCode first (Doe if the spike says yes; Claude Code and Codex later)". RM:30 and AT:367: "run OpenCode or Doe". RM:114 gate: "cloud agents run on OpenCode". R-1121t:395 records that canon was split: "`meta/PROACTIVE-AGENTS.md` says Doe by default for beats and four agent types, `meta/ROADMAP.md` says cloud agent computers run OpenCode at launch". R-1006d:29 planned all three CLIs in the image. ADR-515:31 keeps rule 7's order of 261015-042933 (not read here).
5. **Where the runtime driver sits.** R-1006d:264: "The SDK driver stays on the DorkOS host. The CLI process runs in the box over an exec stdio pipe ... needs no 'DorkOS inside the box'." ADR-516:38 and AT:78: the agent computer runs the headless DorkOS computer side, and the space side reaches it over the contract. R-1006d's own 2026-11-13 note (R-1006d:13) already says "A cloud agent computer runs DorkOS" for the browser; sections 7 and 8 of R-1006d (R-1006d:264, 280) were not updated.
6. **Where policy is decided.** R-1006d:264 keeps "all DorkOS policy (permissions, approvals, tool gates, hooks) in the server". ADR-516:44-46 and ADR 261207-140706 send a signed read-only rules copy to the computer ("`rules.put` under a lease") and split decisions "by authority, not by effect".
7. **Agents moving "and back".** R-1006d:11 and R-1006d:227: "A move _back_ is the same protocol reversed." ADR-808:53 (rule 4): "no back and forth ... Moving an agent ... is a deliberate move of that whole agent". Read together, a deliberate move back is allowed and an automatic one is not; R-1006d's lease model (R-1006d:216-228) predates ADR-808 and is not cited by it. R-1006d:228 also routes "Relay and room membership" by the lease, while AT:242 says Relay's Maildir store retires.
8. **Self-added machines vs moves.** ADR-808:57 (rule 8): an agent on a machine you link to your Mac "lives on your Mac". R-1006d:37 treats a self-host VPS as a "hosted instance" an agent can move to. Which home a self-hosted VPS attaches to when it is linked from the cloud is not stated in these files.
9. **"No account secrets" is undefined.** ADR-705:25 says an agent computer holds "no account secrets". ADR-705:26 says the runtimes' "sign-ins" stay on the computer that runs turns, and R-1006b:205 says "once a vendor login lands in the box ... anything in the box can read it". None of the files defines which secrets "account secrets" covers.
10. **Hub holding vendor tokens.** R-1006b:216: with Sign in with ChatGPT "The host keeps the refresh token; the box gets only short-lived access tokens", where the host may be "a DorkOS Cloud machine" (R-1006b:164). ADR-705:28 says the hub "holds no hosting supplier credentials" and is not a shared host; neither file says whether a person's hub may hold that person's vendor refresh tokens. R-1006b:216 itself marks host-held tokens for separate boxes "Grey".
11. **Who pays inside a cloud computer.** RM:62: "a person pays for their hours and disk with credits"; RM:55: DorkBot on one "needs a card". R-1006b:243 and R-1006b:297: "default cloud boxes to the person's own API key". R-1007:311 and R-1006b:72: Claude Code on DorkOS credits in a box needs an agreement with Anthropic. RM:143 leaves "whether DorkOS may pay for model use inside hosted computers" as an open risk. The files separate machine hours (credits) from model use (open) only implicitly.
12. **What is built for adding a machine.** RM:41: "Built: the wire handshake behind an off switch, the computer record, and a Mac as home over SSH or a VM." AT:211: "'add a machine' (not built)", and AT:66 "nothing starts it (no image target, script or command)". RM:55: "Built: computers link to their home". The two files describe the built state of item 8 and item 14 in different words; which of "over SSH" is built is not settled by these files.
13. **Publish live or not.** ADR-705:36 (rule 12, dated 2026-12-07): "Its contract is merged; the service is being built and is not live". AT:423 and RM:97: live "since 2026-12-11". ADR-705:67 says the record "must change whenever one of the rules does". Not about agent computers, but it is the same record that holds the agent-computer rules.
14. **The demo-claim gate still names the archived plan.** RM:114 files cloud agent computers under "**Everything is a space** (ADR `261015-042933`)". RM:49 says item 13 "replaced the 'Everything is a space' plan ..., now archived", and ADR-705 retires several sentences of 261015-042933 (ADR-705:47-52).
15. **The 2026-07 deferral and its flip conditions.** R-0717:153-157 says a product decision for hosted execution flips DEFER to ADOPT "as a **`remote` AgentRuntime under `services/runtimes/`**". The ADRs chose a headless DorkOS on the far side plus a forwarding runtime on the space side (AT:137, AT:152), not a sandbox-SDK runtime. R-1006d:46 says the deferral "now has to be reversed"; no ADR in this set names R-0717 or R-0721, and none names a hosting provider.
16. **Daytona's standing changed between files.** R-0717:96: "Daytona is the best microVM value at steady state". R-1006d:70 and R-1006d:173: closed source since June 2026, "Avoid as a dependency".
17. **Interactive approvals in a vendor sandbox.** R-0721:43 finds no stdin/PTY in Vercel Sandbox and calls it "the sharpest fit gap". Under ADR-516 the turn's asks travel over the contract (`interaction.respond` is built, AT:134), not over a process pipe. The files do not revisit R-0721's gap against the contract design.
18. **Sleeping vs waking words.** AT:16 defines the wake as waking a chat or agent. RM:50 and ADR-808:73 use "wake" for a sleeping cloud DorkOS starting up for due work. R-1124:83 adds "the host ends itself when idle" for the agent computer. The files do not say which component wakes a stopped cloud agent computer for a schedule.
19. **Laptop memory numbers in canon.** RM:144 states "about 1.5 GB" per agent desktop as an open risk. The source, R-1006d:134-148, marks every figure "[unverified]" and "measure in the prototype".
20. **Mac-side sealed computer placement.** RM:72 and RM:132 keep "Agents with their own sealed computer on a Mac" in Later and "never claimed". AT:198 and AT:202 put `computer-local` on the computer-side path (built, default off, passes conformance, moves onto the contract in step 8, AT:374).
21. **Still open by design** (from the files themselves): the own-process question (AT:215, AT:456); recovery cap values (AT:234, ADR-517:59); the "two homes working together" items (ADR-808:79-85: what a cloud agent may do on the Mac, which connections it can use, how the app on a Mac reaches it, where a shared room or document lives, what travels with an agent when it moves); where the computer list and one inbox live for a person whose home is a Mac (ADR-115:62); whether the cloud DorkOS can sleep when it holds a scheduled agent (ADR-808:73, answered in direction by RM:50 "it wakes for the due work").
22. **Ticket overlap.** RM:72: DOR-2748 (moving sealed agents) "was closed as a duplicate of DOR-2940, and DOR-2940 is the cloud agent computer in item 14". AT:152 and AT:210 cite DOR-2940 for "the agent computer becomes the computer entry, with an image target". The same ticket is cited for the computer entry, the forwarding runtime's turns and the cloud agent computer.
