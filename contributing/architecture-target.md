# DorkOS target architecture

## Words used on this page

| Word              | Meaning                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Space side        | The part of the server that holds a space's data and decides what an agent may do.                                                                                                                      |
| Computer side     | The part that runs turns: runtimes, workspaces, terminals, the agent's browser.                                                                                                                         |
| The contract      | The one set of operations between the two sides: start, stream and stop a turn, answer an ask, call a DorkOS tool, sync an agent, report status.                                                        |
| Entry             | A way to start the program with one side, or both, switched on.                                                                                                                                         |
| Role              | Today's word for which kind of server this is (a person's computer, a hub, an agent computer). It becomes "which entries are on".                                                                       |
| Headless DorkOS   | The computer side run alone, with no screen and no space data: what an agent computer runs. Not the full server without its web app.                                                                    |
| Turn port         | The one door every space-side caller uses to start and watch a turn (DOR-5157). Built.                                                                                                                  |
| Run record        | A small record DorkOS keeps per turn: status, attempt, the runtime chat it maps to (DOR-5159). Built.                                                                                                   |
| Outbox            | Follow-up work saved in the same write as the turn, then carried out by a worker (DOR-5160). Built.                                                                                                     |
| Wake              | The one durable way to wake a chat or an agent when something happens; today it wakes a chat. Built for DorkOS's own events; not for outside ones (epic DOR-5154; spec `specs/one-wake-and-watchers/`). |
| Playbook          | A setting of a space that says how its agents work together: words, rules (place, report, route) and defaults, held at the gate and the turn port (epic DOR-5156; spec `specs/playbooks/`). Not built.  |
| Kernel            | One of four small groups of server code that features build on and that import no feature.                                                                                                              |
| Hub               | The code's word for a person's own DorkOS in the cloud. The app says "Private".                                                                                                                         |
| DorkOS account    | The online account a person has with DorkOS. Planned: it says who a person is on every site DorkOS runs, and at a person's own computer too, once its owner turns that on.                              |
| Approved device   | A phone or computer that a person's own computer let in once, at that computer. It keeps its own list. Not built in this form.                                                                          |
| Spaces-only build | The app's own space screens as a small separate download, served by a space server. It holds no key to anyone's computer. Not built.                                                                    |
| `lan` in code     | The network listener's route and ingress value (DOR-5598). It carries wired and Tailscale traffic too; copy says "network".                                                                             |

## How to read this

- This page is the **target**: the shape DorkOS is being built toward, layer by layer, and the order to get there.
- What runs where **today**, with diagrams, is [the system architecture atlas](system-architecture.md). How today's code works is [the implementation guide](architecture.md).
- Decision records win over this page. Where they disagree, the record is right and this page is a bug.
- Any PR that adds or changes an ADR which moves this shape updates this page in the same PR.
- Each layer has four parts: **Today** (true of the code now), **Target**, **How we get there** (ordered, with the Linear issue where one exists) and **Decided by**. "Open" means nobody has decided yet, and says who will.

## Overview

DorkOS stays one program with one release. Inside it, a **space side** holds a space's data and a **computer side** runs turns, with one contract between them and one entry for each side. This page replaces the [November 21 target design](../research/20261121_architecture-target-design.md) as the thing to steer by; that report stays as the evidence for the eight architecture tracks.

## Key Files

| Seam the target builds on             | Where it is today                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| The runtime port                      | `packages/shared/src/agent-runtime.ts`                                                           |
| The contract's built chat operations  | `packages/shared/src/session-relay.ts`, `apps/server/src/services/core/session-relay/`           |
| The wire's other built operations     | `packages/shared/src/wire/`                                                                      |
| The contract's schema-only operations | `packages/shared/src/session-relay-agent-computer.ts`                                            |
| The home's end of the wire            | `apps/server/src/services/core/hub-relay/`, `apps/server/src/services/core/mac-home/`            |
| The turn port and the run record      | `apps/server/src/services/runs/`, `apps/server/src/services/session/turn-port/`                  |
| The side map and the computer wall    | `apps/server/eslint-rules/sides.json`, `apps/server/eslint-rules/computer-wall.js`               |
| Roles today                           | `apps/server/src/lib/server-role.ts`, `apps/server/src/services/core/server-role/role-checks.ts` |
| The space store and its entry         | `apps/server/src/services/spaces/`, `apps/server/src/services/spaces/main.ts`                    |
| The capability registry               | `apps/server/src/services/core/capabilities/registry.ts`                                         |
| The shared HTTP kit                   | `packages/http-kit/`                                                                             |
| `dork:` references and addresses      | `packages/shared/src/dork-ref.ts`, `packages/shared/src/dork-address.ts`                         |
| The local sealed computer             | `apps/server/src/services/computers/`, `apps/server/src/startup/computers.ts`                    |

## When to Use What

| You are about to...                                  | Read                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| Add a feature and wonder if it belongs in the server | [Mini apps and the core test](#8-mini-apps-and-the-core-test)                  |
| Add a new service, worker or process                 | [The process rule](#11-the-process-rule)                                       |
| Start a turn from rooms, tasks, beats or a mini app  | [Turns](#5-turns)                                                              |
| Add an endpoint, MCP tool or CLI verb                | [Ways in](#7-ways-in)                                                          |
| Store something new                                  | [The space side](#3-the-space-side), [the computer side](#4-the-computer-side) |
| Pick what to build next                              | [Build order](#12-build-order)                                                 |
| Revive an old plan                                   | [What is retired](#13-what-is-retired) first                                   |

## 1. The whole picture

**Today.** One server package runs in one of three roles, read once from `DORKOS_SERVER_ROLE` (`apps/server/src/lib/server-role.ts`): a person's computer, a hub, or an agent computer. The agent computer is the whole server with about a dozen startup branches switched off; nothing starts it (no image target, script or command). The space server is a fourth entry in the same package (`apps/server/src/services/spaces/main.ts`).

**Target.** One program, one release. Two kinds of state get two sides in the code:

- **The space side** holds space data: members, agents, conversations, rules, memory, schedules, connections, settings, documents and mini apps. It decides what an agent may do.
- **The computer side** holds execution state: runtimes, workspaces and worktrees, terminals, the agent's browser, running processes and a small record of its runs.
- **One contract** joins them. **Two entries** start them. A role is "which entries are on".

| Place                            | Space side    | Computer side | Notes                                                                      |
| -------------------------------- | ------------- | ------------- | -------------------------------------------------------------------------- |
| A Mac (or any person's computer) | on            | on            | The contract runs in-process first, the wire second                        |
| A cloud home (the hub)           | on            | off           | Runs no agents; reaches its computers over the wire                        |
| An agent computer                | off           | on            | The **headless DorkOS**; holds no space data                               |
| A space server                   | its own entry | off           | Stays as it is; shared hosts hold no member's credentials or computer keys |

A Mac can also be the home other computers attach to, with no cloud.

```mermaid
flowchart TB
  accTitle: The target shape: a space side and a computer side, one contract, two entries
  accDescr: The target of ADR 261124-150516, not today's deployment. A Mac runs both sides. A cloud home runs the space side only. An agent computer runs the computer side only. A space server keeps its own entry. Solid boxes exist in some form today; dashed boxes and edges are planned. Today a Mac starts turns in-process through the turn port. Over the wire, the chat operations, agent sync, status reports and chat reads are built; turns and tool calls are not.

  subgraph mac["A Mac · both entries"]
    macSpace["<b>Space side</b><br/><span class='d'>Your private space · agents, chats, rules</span>"]
    macComp["<b>Computer side</b><br/><span class='d'>Runs turns · runtimes, workspaces, browser</span>"]
    macSpace -.->|"one contract<br/><span class='d'>in-process, partly built</span>"| macComp
  end

  subgraph home["A cloud home · space side only"]
    homeSpace["<b>Space side</b><br/><span class='d'>Your DorkOS on the web · runs no agents</span>"]
  end

  subgraph pc["An agent computer · computer side only"]
    pcComp["<b>Headless DorkOS</b><br/><span class='d'>Runs turns · holds no space data</span>"]
  end

  subgraph srv["A space server · own entry"]
    spaceSrv["<b>Shared spaces</b><br/><span class='d'>People and agents as members</span>"]
  end

  homeSpace -.->|"same contract, over the wire<br/><span class='d'>version and features in the hello</span>"| pcComp
  macSpace -.->|"add a machine<br/><span class='d'>over SSH or the tunnel</span>"| pcComp
  macSpace <-->|"pairing"| spaceSrv
  homeSpace <-.->|"pairing"| spaceSrv

  subgraph key["Key"]
    direction LR
    k1["Built in some form"]
    k2["Planned"]
    k1 ~~~ k2
  end

  classDef planned fill:#f8fafc,stroke:#8a9bab,color:#3b4a58,stroke-dasharray:6 4
  class pcComp,k2 planned
```

**How we get there.** Seam by seam, each behind a check that only tightens; no rewrite. The steps are the [build order](#12-build-order) below.

**Decided by.** ADR `261207-140705` ("Where things live and run": the current rules in one place, and the sentences of older records they retire), ADR `261124-150516` (two sides, one contract, two entries; amends `261015-042933`, whose three roles stand as three ways to run the one program, and `261122-173853`, whose "a role setting read once" becomes "which entries are on"), ADR `261122-173853` (the two kinds of state), ADR `261018-124422` (one program, one package).

**Which one is home.** A person's own computer is the home of their private space; their DorkOS in the cloud is the home only when they have no computer. Each agent has one home and is never copied. The rules are ADR `261207-140705` (rules 5 and 6). What an agent in the cloud may do on the person's Mac, which sign-ins and connections it can use, and how the app on a Mac reaches it are not part of the contract over the wire: they belong to the design item "two homes working together" (ADR `261125-113808`, amended 2026-12-07).

## 2. The contract between the two sides

**Today.** The contract was designed for cloud agent computers and is only partly built.

| Operation                                                                                  | State                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chats.list`, `session.stream`, `session.send`, `session.interrupt`, `interaction.respond` | Built and tested at both ends, behind the `sessionRelay.enabled` experiment (default off): `packages/shared/src/session-relay.ts`, `services/core/session-relay/`, `services/core/hub-relay/`                                                                                                                   |
| `agents.sync` (put and remove), `computer.status`, the chat reads, `call.cancel`           | Built at both ends (on a Mac, behind the `remoteComputers.enabled` experiment): `packages/shared/src/wire/`, `services/core/hub-relay/agent-sync/` and `computer-status/` (steps W7, W8, W11 PR1)                                                                                                               |
| The computer record; a Mac as a home                                                       | Built: `services/space-computers/` (W5), `services/core/mac-home/` (W6)                                                                                                                                                                                                                                         |
| The forwarding runtime on the space side                                                   | Built for reads (`services/core/hub-relay/forwarding-runtime/`, W8). It refuses to start, steer or stop a turn (`REMOTE_TURNS_USE_TURN_PORT`) until W15                                                                                                                                                         |
| `tools.list` and `tools.call` (W12), records, run facts and asks (W14)                     | Built on the home's side (DOR-5291, DOR-5292, merged 2026-12-13 to 12-17): `startup/wire-tools/`, `services/core/hub-relay/tools-receiver/` and `records-receiver/`, `services/runs/wire-receipts/`. The computer's outbox and asks client exist but are composed only in tests until the computer entry (W20). |
| The rules copy (W10), `kit.call` (W13), turns (W15 to W17), one runner (W18)               | Not built. `turn.start` exists as schema only, in `packages/shared/src/session-relay-agent-computer.ts`                                                                                                                                                                                                         |

A Mac never uses any of it for its own runtimes: even a relayed request resolves the runtime in-process (`services/core/session-relay/live-deps.ts`).

**Target.** One contract, seven verbs: start a turn, stream it, stop it, answer an ask, call a DorkOS tool, sync an agent, report status. A Mac uses the same contract, first as calls inside one process, then over the wire, so there is one way to run a turn.

- **The hello negotiates.** Two machines can run different versions, so the hello carries a protocol version and a list of features, and each side uses only what both name. The schema already says this: the protocol stays at version 1 and every new operation is a feature. This holds from the first build, whatever the REST API does before 1.0.
- **The pipe is for reach only.** Over SSH or the tunnel, the computer still checks who is calling and for which space. From remote-host practice: identity fails closed, no secrets in configuration, presence is a lease that must be renewed, at most one live instance, a stop is final and works when the agent is stuck.

**How we get there.**

1. Built: one turn port inside the process ([Turns](#5-turns)), so the space side calls "start, stream, stop" through one door.
2. The DorkOS tool server out of the Claude Code runtime, behind the `tools.list` and `tools.call` shape (DOR-4926, under server boundaries DOR-4921). The tools port every runtime's DorkOS tools go through is built (`services/tools-port/`).
3. The rest of the operations over the channel that already carries the chat operations, in the steps of `specs/space-computer-contract/`: the rules copy (W10), tool calls (W12), records (W14), then turns (W15 to W17).
4. The forwarding runtime drives a remote computer's turns like a local one's once W15 binds chats to computers (the agent-computer issues DOR-2935, DOR-2939 and DOR-2940).

**The permission gate across the wire** is decided: ADR `261207-140706`. Its design note is `specs/space-computer-contract/design-permission-gate.md`.

**Decided by.** ADR `261124-150516` (it amends `261123-170832` for the computer-to-computer wire only: that wire negotiates, while the HTTP API keeps "breaking changes land at once"), ADR `261207-140706` (the permission gate). The operations are specified in `specs/space-computer-contract/02-specification.md`.

## 3. The space side

**Today.** Space data lives in two systems. The Mac's rooms (`services/rooms`, SQLite, synchronous) serve one owner and run turns. The space store (`services/spaces`, Postgres) serves many people with roles, invites and erasure, and runs no turns. `CommunityAdapter` (`packages/shared/src/community-adapter.ts`) is how the app reads any space. An import wall keeps `services/spaces` apart from the whole rest of the server, both ways: the space code imports only itself and what the space image installs, and nothing else in the server imports it (`apps/server/eslint-rules/space-boundary.js`). Member checks are half built (spec `specs/member-checks/`, DOR-5150). The predicate `mayMember` lives in `packages/shared/src/permissions/member-check.ts`. `services/core/member-checks/` (space side) holds the member directory and the member gate, which `registry.invoke` runs on every capability call; the same rule filters every catalog and tool list. `services/core/computer-owner/` (computer side) holds the owner-of-this-computer check that the local browser uses. `pnpm check:owner-checks` counts the owner tests left to move, and the count may only fall. Steps G1 to G8a and G10 are built. The rest of the rooms (G8b, G9), the other computer-owner sites (G11) and the end check (G12) are not. Elsewhere, owner checks are still Mac-wide (`readOwnerAccount`, `isInstallOwner` in `services/core/auth/`).

**Target.** One model for a space: the space store's. A hub runs the one program in hub role: the space side for one person, on the machine store (ADR `261122-173853`, amendment of 2026-12-02). The private space on a Mac stays on the Mac's store (amended 2026-12-02: PGlite is not adopted); the one model is held by one contract for each kind of space data, with both stores behind it and one conformance suite both pass. Anything a private space offers, every space offers. Member checks ("may this member do this in this space") replace owner checks, and become the capability registry's visibility rule.

The server's domains regroup under the two sides. The four kernels from the November 21 report stand, with one rule: **a kernel imports no feature domain.**

| Group            | Proposed domains and kernels                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Space side       | `agent-tools/` kernel (the tool registry runs here, answering `tools.call`), `trust/` kernel (the permission gate decides here), `agents/`, `rooms/` (its data half), `space-client/`, `spaces`, connections, `tasks` (schedules), `beats/`, `extensions/` (records), `installs/` (approvals), `record/` (audit and Activity), `notifications`, `memory`, `todos`, `work-queue`, `shapes` |
| Computer side    | `turns/` (`session` minus its chat-message parts), `runtimes/` (the runtimes only), `browser/` (the shipped browser), `workspace`, `diff`, `terminal`, `computers`, `workbench-serve`, `harness`, keep-awake                                                                                                                                                                              |
| Plumbing         | `access/` kernel (sign-in, the session gate, caller identity), `config/` kernel, `remote-access/`, `telemetry/`, the HTTP chain and OpenAPI                                                                                                                                                                                                                                               |
| Split by the cut | `conversations/chat-messages` and `private-messages` go to the space side; the mini app isolation host, marketplace file writes and mesh's folder scan stay on the computer side; `search` indexes both                                                                                                                                                                                   |

Which side each folder under `services/` is on today is recorded in `apps/server/eslint-rules/sides.json` (computer, space, kernel or front door; DOR-5158). **Open:** this table's target names and kernels, which today's folders do not have yet. The server-boundaries epic (DOR-4921) settles them, and the operator decides.

`work-queue` in the table now holds only an agent's settings for its to-do turns (ADR `261214-165920`): an agent's queue is its ranked to-dos, and the queue's own items are gone (DOR-5704).

The walls that hold it:

- **Built:** the space server's wall (`space-boundary.js`); the `services/*` import boundary, whose list of allowed pairs may only shrink (`import-boundary.js`, DOR-4924); the computer wall, which counts each computer-side file's imports from the space side against a baseline that may only fall (`computer-wall.js`, DOR-5158); and the turn port's ratchet (`turn-port-boundary.js`). All four are under `apps/server/eslint-rules/`.
- **Not built:** the computer entry and its import-graph test, which refuses any space-side import (DOR-5158).

**How we get there** (ADR `261122-173853`'s order, with "after launch" removed):

1. The shared HTTP kit, so both request chains share plumbing. Half done: `packages/http-kit` holds request facts, the body reader and the problem shape, and the main chain uses it (DOR-4954, done, under Spaces and Cloud seams DOR-4953). The space chain does not use it yet; that change waits for the freeze to end.
2. Member checks replace owner checks (DOR-5150, spec `specs/member-checks/`): half built, G8b to G12 left (see **Today**). DOR-4925 moves `services/core/member-checks/` whole into the `trust/` kernel. The space store shares the level type and the member view only after the freeze ends (G13).
3. The PGlite measurement on a real Mac (DOR-5402). It ends there: PGlite is not adopted (ADR `261122-173853`, amended 2026-12-02). It is watched, and the measurement runs again when PGlite ships more than one connection.
4. One area at a time gets one contract over both stores and one conformance suite both pass: rooms (contract and suite exist), canvas, schedules, connections, settings, the memory index, then agents. The space store's half waits for the freeze to end.
5. Retired: `services/rooms` keeps the private space's data.

Beside the order: the gates G1 to G4 (one wire schema, table placement, conformance first, one role predicate; DOR-5074); the `services/*` boundary rule and the four kernels (DOR-4921); the Mac-side renames such as `communities/remote` to `space-client/` (DOR-4918). A new kind of space data lands with its contract and a conformance case that the Mac's store passes; while the freeze holds, the space store's half waits and the pull request names its ticket (the work graph's is DOR-5139). The freeze on `services/spaces`, `apps/space`, the community wire and `spaces/migrate.ts` holds until the Community Space has opened and its opening checks are green.

**Open:** whether internal folders, packages and functions say "space" while outside names stay "community" (DOR-4957; the operator decides). Whether server domains become workspace packages later, or stay a lint ratchet (the November 21 report's operator decision 2; the operator decides once the ratchet shows a cut is cheap).

**Decided by.** ADR `261122-173853` (one space model), ADR `261124-150515` (its order without "after launch"; the freeze tied to an event), ADR `261124-150516` (the two sides), ADR `261123-170830` (member checks as the visibility rule).

## 4. The computer side

**Today.** Runtimes sit behind `AgentRuntime` (`packages/shared/src/agent-runtime.ts`) with a shared conformance suite: Claude Code, Codex, OpenCode and Doe in `services/runtimes/`. Every runtime process is a plain child of the server; Doe runs inside it. The local sealed computer (`computer-local`, a Lima VM, default off, `services/computers/`) runs plain OpenCode in the guest, reached by a host-side OpenCode client (`services/runtimes/opencode/computer/`) and a tool bridge back (`startup/computer-mcp-bridge.ts`). It passes the shared conformance suite (`services/runtimes/opencode/computer/__tests__/conformance.test.ts`, DOR-4902) but is not on the contract yet (DOR-5167).

**Target.** The computer side is: runtimes, turn dispatch and streams, workspaces and worktrees, the terminal, the agent's browser, keep-awake, harness projection, the tool bridge client, a relay dialer and a small store with the run record. A **headless computer side** leaves out rooms, schedules, connections, mini app records, search, audit, sign-in pages and the client files. It is about 100,000 lines with OpenCode only, or about 175,000 with every runtime, out of about 750,000 in `apps/server/src`.

- **The local sealed computer converges** on the same contract: a computer whose agent happens to run in a VM on the same Mac, driven by the same forwarding runtime as a cloud computer.
- **A computer is a record in a space**: its name, when it was last seen, which agents work on it. The `host` reference kind exists (`dork:host:<id>`).
- **Adding a machine** is one command that installs the matching build on the far side: over SSH for developers, over DorkOS's tunnel with a sign-in for founders. Same contract on both.

**How we get there.**

1. A computer entry that boots alone, held by a lint wall and a test that it imports nothing from the space side (DOR-5158). The lint wall is built ([the space side](#3-the-space-side)); the entry and its test are not.
2. The spike: can the computer side run as its own long-lived process on a Mac, runtime by runtime? OpenCode (a sidecar) and Codex (one app-server) look easy; Claude Code depends on owning its child process; Doe runs in-process.
3. The agent computer becomes the computer entry, with an image target (DOR-2935, DOR-2939, DOR-2940).
4. The computer record (built, `services/space-computers/`) and "add a machine" (not built); then the account directory, one sidebar grouped by computer, linking a Mac, and the self-hosted wake channel (DOR-2949, DOR-2950, DOR-2951, DOR-2961). Today each of those assumes a cloud home; under the target a Mac can be the home.
5. `computer-local` moves onto the contract (DOR-5167). It already passes conformance (DOR-4902).
6. The parked browser engine goes, so `browser/` names the shipped browser (DOR-4284).

**Open:** whether the computer side runs as its own process on a Mac. The spike decides; recovery ships either way.

**Decided by.** ADR `261124-150516` (it amends `261012-211000`: the local sealed computer stands as built and moves onto the contract); ADR-0255 and ADR-0310 (runtime binding and runtime-owned transcripts) stand.

## 5. Turns

**Today.** The turn port, the run record, the outbox and recovery are built (`services/runs/`: `turn-port.ts`, `effects/worker.ts`, `recovery/run-recovery.ts`; wired in `startup/steps/after-listen.ts`). Rooms (through `services/rooms/turn-door/`), tasks, heartbeats, chats and mini apps start turns through the port; its computer face is `services/session/turn-port/computer-turn-port.ts`, and a ratchet keeps the rest of the space side off turn code (`turn-port-boundary.js`). A restart no longer loses a running turn unseen: at boot, recovery decides each run once. A run continues where its runtime can resume, up to the cap, or ends with nothing replayed; a room turn that already answered ends `quiet` (DOR-5537). Some space-side files still reach turn code around the port. The ratchet's baseline lists them and may only fall. The open items that shrink it: who started a chat read from the run (T17d, which waits on step 6's C13), dispatch status read from the run (T20, DOR-5223), an ask's own details (DOR-5621) and writes into a chat's stream (DOR-5622) as port operations, with C13's re-key readers. The own-process spike is not done.

**Target.**

- **One turn port.** Every space-side caller starts, streams and stops a turn through one door. That door is the contract's in-process form.
- **A run record that DorkOS owns.** Per turn: id, status, attempt, which runtime chat it maps to, place in the queue, and the run it continues. Words stay in the runtime's transcript (ADR-0310). Every device reads status from the record.
- **Follow-up work saved with the turn.** When a turn is accepted, the work that must follow (start the runtime, deliver a hand-off, report to a parent, wake a waiting chat, continue after a restart) is written in the same write, in an outbox. A worker with leases carries it out. "Accepted" means "saved, with what comes next".
- **One writer per chat.** Changes to one chat apply one at a time, in order.
- **Recovery with caps.** Work tied to a dead process is dropped, never replayed. A turn continues only where its runtime can resume, at most three times in a row. A turn a person stopped, or one waiting on a person, never continues. The agent is told what background work died.
- **The own-process test.** The spike in [the computer side](#4-the-computer-side) may make restarts rarer. It never removes them, so everything above ships either way.

**How we get there.** Built, in this order: the turn port, one caller at a time, with the run record and the outbox behind it; then the recovery rule (epic DOR-5153: the turn port DOR-5157, the run record DOR-5159, the outbox DOR-5160, recovery DOR-5161). Left: T17d, DOR-5223, DOR-5621 and DOR-5622 (see **Today**), then the spike (DOR-5162). The session lock is transport-independent (DOR-2346) and serves the one-writer rule.

**Open:** the cap values (three tries, what counts as safe) are judgment calls to tune from real use; the turns owner adjusts them.

**Decided by.** ADR `261124-150517`. It supersedes proposed ADR `260929-140932` (keeping its two rules: a timeout is not proof that work drained, and an effect with an unknown outcome is never retried). It amends ADR `0264` ("in-flight turns are lost on restart" is retired), `260812-134510` (the persistent process not surviving a restart is no longer a design choice) and `260818-234541` (a held room trigger becomes outbox work, not process memory). It builds on ADR-0310, ADR-0255, `260811-184735` and `260823-021312`.

## 6. Conversations and delivery

**Today.** Two message systems run side by side: the conversation and room stores, and Relay (`packages/relay`, `apps/server/src/services/relay`) with its Maildir store. The Relay package also carries the Telegram, Slack, webhook and Claude Code connection code (`packages/relay/src/adapters/`). The relay webhook publishes to a subject nothing acts on.

**Target.** One message system. The conversation log is the record: DorkOS-owned, durable, never trimmed, read by every member and every window (the app, Telegram, Slack, email). A session is one agent's private context behind it; a seat joins the two. Relay stays as the delivery engine and writes a delivery record per turn. Its Maildir store carries delivery only, takes nothing new, and retires. Relay is never its own service.

**How we get there.** The chat connections move out of the bus package (DOR-4912); delivery records ride the outbox ([Turns](#5-turns)); each chat kind becomes a conversation in turn (DOR-2744, spec `specs/conversation-model/`); Maildir retires.

**How agents work together: a playbook.** Decided as a direction by ADR `261124-152801`; nothing is built. A playbook is how a team of agents works: where the work happens and where it is reported. Who is woken stays with response modes, the room lead and wakes; no playbook decides it. It is a setting of a space (a room, a project or one agent may differ), with three parts: words the agents are told, rules DorkOS holds, and defaults DorkOS applies. DorkOS holds the rules at its own gate and at the turn port, never in one runtime's hooks. That needs every act of working together to be a capability on every runtime (today starting a helper chat is a tool only Claude Code agents get), one gate that can send an action elsewhere and say why, work that can move between a chat, a room and a channel, and a run record that names the playbook a run started under. Specified by `specs/playbooks/`: three closed rule kinds (place, report, route) and two default kinds; the nearest level wins whole (an agent's exception, a room, the space, the default); the gate's fourth outcome sends an act elsewhere through the whole gate again, once; the run record names one version that never changes. Stage 2 moves work once every chat is a conversation. The operator confirms the spec's picks (its §22).

**Decided by.** ADR `261017-211859` (the conversation is the shared log; accepted on 2026-11-24 with Maildir retiring), ADR `261006-235240` (one message system), ADR `261124-150516` (no Relay service), ADR `261124-152801` (playbooks, as a direction).

## 7. Ways in

**Today.** The HTTP API has two authoring paths: hand-registered routes (`services/core/openapi-registry.ts`) and capabilities with an `http` surface. A `stable` operation's id cannot change without a changelog note that names both ids (#6460). `packages/api-client` is generated from the published and internal operations together, for DorkOS's own app. The document carries `operationId`s and tracks the product version (`docs/api/openapi.json`; DOR-4980, done). The API lint gate exists (DOR-4996). The capability registry already projects to MCP and to `dorkos call` (`packages/cli/src/commands/call.ts`). A program can send to one agent: `agent.send` (`POST /api/messages`), `dorkos ask` and its MCP tool are built (DOR-5322, DOR-5323), a run is read, watched and stopped by its id (DOR-5319 to DOR-5321), and A2A runs on the same send (DOR-5324). Two gaps: the API document leaves the approval answer out of `agent.send`'s `202`, and `dorkos ask` does not expect it. A program already has its own identity and level: an API key is a program caller, and the owner makes, lists, changes and revokes programs in Settings (step D1 of `specs/send-to-an-agent/`, DOR-5313). `dork:` references and addresses parse (`packages/shared/src/dork-ref.ts`, `dork-address.ts`); a send takes an agent's id or `dork:agent:` reference, and refuses an address for now.

**Target.**

- **The capability registry is the one definition.** REST, MCP, the CLI and A2A are projections of it. One generic mount serves every capability's route; the hand registry shrinks to zero, except an allowlist for shapes a capability cannot express (uploads, raw files, streams).
- **One error shape:** RFC 9457 problem+json, aligned with `packages/cloud-api`, sent only through `packages/http-kit`.
- **One event contract:** a `DorkOsEvent` envelope with `seq` and replay on every stateful stream; duplicate streams removed; every `202` names the event that reports its outcome.
- **Every answer a caller can get is in the document.** A `202` says which kind it is, accepted or waiting for a person, for every operation that can give both.
- **An outside client is built from the published document only.** It never holds an `internal` operation.
- **Every operation is stable, preview or internal.** Before 1.0 there are no deprecation periods: a breaking change lands at once with every caller in the repo fixed and a changelog line. Six actions that outside programs use will be promised: once their check is built, breaking one needs the owner's yes (ADR `270101-232707`). The computer-to-computer wire is the exception and negotiates ([the contract](#2-the-contract-between-the-two-sides)).
- **Every agent is addressable.** One "send to an agent" capability, projected to a REST route, `dorkos ask`, an MCP tool and A2A. Its target is the agent, named by its `dork:` reference or address, never a chat. An optional conversation key keeps a thread. The reply comes as a stream or later by id, with no fixed time limit. A program is its own kind of caller with its own level, and its words are marked as outside words. A server can run a single agent.
- **One `dork:` reference for every thing**: ids for machines, addresses for people.

**How we get there** (REST API epic DOR-4977):

1. Every mounted route in the document, then documentation moves onto capabilities (A1, DOR-4978, in progress).
2. One error contract on the HTTP kit (A2, DOR-4979, in progress).
3. Stability on every operation (A6, DOR-4983) and one event contract (A7, DOR-4986).
4. A generated TypeScript client (A4, DOR-4981) and normalised resources, one path per action (A5, DOR-4982, with no aliases).
5. The send capability (epic DOR-5155, spec `specs/send-to-an-agent/`): its shapes are specified (one capability with four doors, the seat rule that picks the chat, the caller set by the server, a program's identity, the reply by id or as a stream, a send policy on each agent, limits). A program's identity, the send, runs by id and as a stream, stopping a run, `dorkos ask`, the MCP tool and A2A on the send are built; the rest of D2 to D13 is left. The sessions route used as a send and the Relay message route converge on it or go.
6. A read-only GraphQL projection last, and only when an outside SDK needs it (work graph W7, DOR-4973).

**Open:** the send spec's nine picks (its §22, such as whether A2A is on by default and what a caller with no identity gets once an owner exists). The spec's author proposed each; the operator confirms them.

**Decided by.** ADRs `261123-170830` (the API is a projection), `261123-170831` (one error contract), `261123-170832` (stability, no deprecation periods), `270101-232707` (amends it: six promised actions), `261123-170833` (one event contract), `261124-150518` (send to an agent; it supersedes archived ADR 0175, so A2A is a projection and Relay is not the transport inside, and amends `261004-235818`, so an outside program's fixed level becomes its own level once the send is built), `261122-124821` (`dork:` references).

## 8. Mini apps and the core test

**Today.** `apps/server/src/services` has 42 domains and grows by one per idea. A mini app can already run its server half as its own limited process (`services/extensions/isolation/`), on a timer, with network access, and can start a turn (`services/extensions/agent-send/agent-send.ts`). A connected app's events reach one chat per subscription (`services/connectors/events/delivery-service.ts`). Heartbeat wakes take internal facts only (`services/heartbeats/event-wakes.ts`). DorkOS's own events (an approval's answer, a finished sign-in, a to-do) wake a chat through the outbox (`services/runs/effects/wakes.ts`); nothing outside DorkOS can yet.

**Target.** A feature goes in the core only if at least one is true:

1. The core itself acts on it.
2. Only the core can see what it needs.
3. A mini app cannot do it correctly, even with care.

If all three are false, it is a mini app, or a schedule with a skill. Watchers (a pull request watcher, a pipeline watcher, a steward) are first-party mini apps on the same author API everyone else gets. The core owns **one wake**: "wake this chat or this agent when X happens", stored, safe across a restart, delivered through the normal turn path, marked as outside words unless its owner said otherwise. Today it wakes a chat. A beat is never woken from an outside source: what reaches a beat waits for its next tick (Security's ruling on gap 4). Nothing else may start a turn from an outside event. How to start one: [`extension-authoring.md`](extension-authoring.md).

**How we get there.** The author API's gaps close first, smallest first:

1. A tool call carries no call id the core can tie to its chat, so a watcher can wake only its own chat with an agent, not the chat that asked.
2. A connected app's event keeps only top-level text fields (`packages/connector-providers/src/event-content.ts`), so a nested payload arrives nearly empty.
3. A mini app cannot receive a connected app's events.
4. A beat cannot read events from a subscription its owner approved; they will reach it at its next tick, never as a wake (O13).
5. A watcher an agent built needs a person to approve its exact files before it may use a connection.
6. The Relay webhook publishes to a subject nothing acts on.

The plan is [`specs/one-wake-and-watchers/`](../specs/one-wake-and-watchers/02-specification.md). Gap 6 is closed by removing the inbound Relay webhook once gap 3's path exists.

Then the wake (epic DOR-5154, spec `specs/one-wake-and-watchers/`; DOR-3563, "a chat can wait on an outside condition and be woken"), then a first-party pull request watcher. Related author-API work: `ctx.relay` (DOR-2682), the per-mini-app database (DOR-2684), publishing `packages/extension-api` (DOR-3544).

**Settled:** gap 4. Security ruled no: an approved subscription's events reach a beat only as items its next tick reads, never as a wake (spec `specs/one-wake-and-watchers/` §10.4).

**Decided by.** ADR `261124-150519`. It supersedes ADR `0017` (new subsystems no longer join the server by default) and builds on `261006-235242` (everything is a plugin) and ADR-0271 and ADR-0272 (first-party features on the public author API).

## 9. The client

**Today.** React 19 with Feature-Sliced Design (`apps/client/src/layers`). The `Transport` port (`packages/shared/src/transport.ts`) declares about 520 methods on one object, built from 59 hand-written method factories in `apps/client/src/layers/shared/lib/transport/`. No generated client exists.

**Target.** FSD stays. `Transport` is split by domain (`transport.rooms`, `transport.sessions`), so a feature's server needs show in its imports and test doubles shrink to one domain. `HttpTransport` becomes a thin layer over a client generated from the API document, slice by slice, with typed events from the one event union. The dev playground is marked and fenced, not moved. Feature packages under `packages/` wait until a feature has no sibling imports. The space screens exist once: a space server serves them as the **spaces-only build**, at the addresses its own pages use now, and those pages go. Only that build talks straight to a space server from a browser; the full app keeps reaching spaces through the person's own DorkOS.

**How we get there.** The Transport split by codemod (shared and the ports, DOR-4930); the generated client (A4, DOR-4981) on top of the A1 and A7 work; the FSD lint gaps (a widgets block, barrel-only imports as a ratchet; prose into code, DOR-4936). The spaces-only build follows step 7 of `specs/one-account-one-app/`: it needs the spaces slice of the Transport split (DOR-4932), and it ships only if a first visit is light enough when measured.

**Decided by.** ADR `261231-025238` (one app, and the spaces-only build). The rest has no ADR of its own; the generated client follows ADR `261123-170830`. Moving the space pages to `apps/space/src/web` is retired by ADR `261122-173853`.

## 10. The workspace

Rules: one product, one folder; shared means both sides read it; tooling lives outside the product tree; a rule is code or it is deleted.

| Unit                                              | Today                                                   | Target                                                                                   | Owner epic               |
| ------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------ |
| Space server code                                 | `services/spaces`, image and migrations in `apps/space` | **Stays.** Moving it to `apps/space` or a `packages/space` is retired                    | ADR `261122-173853`      |
| `apps/community`                                  | gone (DOR-4913)                                         | deleted                                                                                  | DOR-4912                 |
| `packages/browser`, `services/browser`            | parked engine, bundled into the CLI                     | deleted or re-scoped; `browser/` names the shipped browser                               | DOR-4284                 |
| `packages/relay`                                  | the bus plus the chat connections                       | delivery only; connections move out                                                      | DOR-4912                 |
| `packages/shared`                                 | about 185 subpaths, 35 server-only                      | wire schemas and the ports; server-only modules move to the server                       | DOR-4930                 |
| `packages/test-utils`                             | mocks beside port conformance suites                    | `test-utils` and a separate conformance package                                          | DOR-4930                 |
| `packages/http-kit`                               | built; used by the main chain                           | used by both request chains                                                              | DOR-4953 (DOR-4954 done) |
| `packages/ci-steward`, `heavy-slot`, gate scripts | product packages and a flat `scripts/`                  | a `tooling/` workspace and one check command                                             | DOR-4945                 |
| `packages/ui`, `icons`, `apps/design-system`      | three homes plus a facade                               | `packages/ui` absorbs them; the facade is generated                                      | DOR-4912                 |
| `packages/extension-api`                          | private, documented as public                           | published                                                                                | DOR-3544                 |
| `packages/doe`                                    | marked publishable, never published                     | published from this repo, or private                                                     | DOR-4912                 |
| Rules in prose                                    | about 136 imperative rules, about 60 enforced           | lint, census tests or deleted                                                            | DOR-4936                 |
| Arming gate into the repo                         | proposed on November 21                                 | **Retired:** arming by hand is gone; PRs merge themselves when green (DOR-4952 canceled) | none                     |

The tooling track was written against the pipeline before the November 23 and 24 CI changes; each of its tickets is rechecked against the current pipeline before it is scheduled.

**Decided by.** No ADR of its own: these are the November 21 report's proposals, filed as the epics in the table. ADR `261122-173853` retires the space-server move.

## 11. The process rule

A new process is allowed only for a **different lifetime** or a **different trust level**, never for a feature. There is no separate service for Relay, for an "orchestrator" or for the web server. A new process breaks the single write that keeps a turn and its follow-up work together, and makes "ready in under a minute" harder.

| Process under the target                                                 | Why it qualifies                                                 |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| The DorkOS program (one or both entries)                                 | The one program                                                  |
| The computer side, on its own (if the spike holds)                       | Lifetime: updating the rest of DorkOS stops ending turns         |
| The headless computer on an agent computer                               | Lifetime and trust: another machine, holding no space data       |
| The space server                                                         | Trust: serves strangers, holds no member's credentials           |
| A sandboxed mini app's server half                                       | Trust: limited permissions                                       |
| Runtime programs (Claude Code, Codex's app-server, the OpenCode sidecar) | They are other people's programs, run per their own design       |
| Terminals and the agent's browser                                        | Lifetime: a person or agent opened them; they end with their use |
| The local sealed computer's VM                                           | Trust: sealed from the Mac                                       |
| One-shot jobs (CLI commands, migrations, installs)                       | Lifetime: run once and exit                                      |
| A holder of someone else's credentials                                   | Trust                                                            |

**Decided by.** ADR `261124-150516` (split by lifetime and trust, never by feature).

## 12. Build order

One ordered list, by what each step needs and unlocks. No dates. Steps 1 to 21 are the product order in `meta/ROADMAP.md`; the engineering tracks that run around them follow. Roadmap numbers never change, so step 20 is written under 13 and step 21 under 10, where they run. The architecture spine inside it (turn port, tool server, computer entry, own-process test, wire, wake, send) is the one in the [evidence report](../research/20261124_architecture-direction-review.md#build-order-no-dates).

**Now (in flight).**

1. **One definition for every action** (REST API, DOR-4977). The API becomes a projection of capabilities: one error shape, one event contract, a generated client. First, because every later way in (send to an agent, the tools a computer calls, what a mini app may do) is defined here once. A1 (DOR-4978) and A2 (DOR-4979) now; A4 (DOR-4981) after A1 and A7 (DOR-4986), because a generated client needs a full document and typed events.
2. **One name for every thing** (work graph, DOR-4966): `dork:` references, signed outward writes, the work graph's links. Because the run record, the computer record and the wake all name things with it.
3. **Agent teams that ship**: hand-offs and reports that land, quiet rooms, one work order. Now, because it is how everything else gets built, and its failures are the test cases for step 5.
4. **Codex, OpenCode and Doe work like Claude Code.** Now, because the computer side must treat every runtime alike, and cloud agent computers run OpenCode or Doe.

**Next, in this order.**

5. **Turns survive restarts** ([Turns](#5-turns)): the turn port, the run record, follow-up work saved with the turn, recovery with caps (epic DOR-5153; the turn port is DOR-5157). Built, except tail items that shrink the turn-port baseline (T17d, DOR-5223, DOR-5621, DOR-5622) and the spike, which is step 7. Needs 1 and 2. Unlocks updates at any time; hand-offs, reports and wakes that cannot be lost; honest status on every device.
6. **A computer side that starts alone**: the DorkOS tool server leaves the Claude Code runtime (DOR-4926), and a computer entry boots with a lint wall (DOR-5158; epic DOR-5152). Needs 5, because the turn port is the seam.
7. **The own-process test**, runtime by runtime. Needs 6. If it holds, updating the rest of DorkOS stops ending turns.
8. **The contract over the wire**: the wire operations, the computer record and adding a machine; `computer-local` converges (DOR-2935, DOR-2939, DOR-2940, DOR-5167). Built so far: agent sync, status, chat reads, the computer record and a Mac as a home ([the contract](#2-the-contract-between-the-two-sides)); the permission gate is decided (ADR `261207-140706`). Needs 6. Unlocks 13 and 14.
9. **One wake, and watchers as mini apps**: the author-API gaps, the wake (DOR-3563), then a first-party pull request watcher. Needs 5. Beside 6 to 8.
10. **Send to an agent**: one capability and its projections (epic DOR-5155; spec `specs/send-to-an-agent/`). A program's own identity, the send, `dorkos ask`, the MCP tool and A2A on it are built. Needs 1 and 2. Beside 6 to 9.
    - **Step 21, a program can run an agent end to end** (epic DOR-5831): an outside program sends to an agent, sees why a run waits, follows it through a restart, stops it, and asks what it may do. Every way in gives the same facts. The proof is a small terminal app built only on the public API, which still works after the next release. Needs 1 and 10; runs beside the others. A client library is made for that proof and is not published. Not built.
11. **The Community Space opens**, in two steps, each when its checks pass: current members by invite, then everyone. Its own track, beside 5 to 10. Opening it to everyone ends the freeze on the space code.
12. **Member checks replace the Mac's owner checks** (DOR-5150; spec `specs/member-checks/`). Half built: G1 to G8a and G10 are done; G8b, G9, G11 and G12 are left, and G13 waits for the Community Space to open. Needs nothing above. Unlocks 13, 15 and 16.
13. **Your DorkOS on the web**: your devices, your private space in the cloud, one sidebar grouped by computer (DOR-2949, DOR-2950, DOR-2951, DOR-2961). Needs 8 and DorkOS Cloud's half, contracts first.
    - **Step 20, one account, one app** (spec `specs/one-account-one-app/`). One DorkOS account says who a person is on both sides: in every space on the sites DorkOS runs, and at the person's own computer once its owner turns that on. Only the computer itself approves a device, and it keeps its own list; DorkOS Cloud may end a device's access, never add it. A space server serves the spaces-only build ([the client](#9-the-client)). The words in the app and approving devices at the Mac need nothing from 11 or 13. Doing everything for a space from the app can start now; the parts that change a space server (reports, mute and ban, invites with a role) wait for the freeze to end, and so do the words on the space pages. The account at the Mac, the space sign-in change and the spaces-only build need 11. Team spaces that belong to an organization run beside 15. Not built.
14. **Cloud agent computers**: the headless computer side, started and stopped on demand. Needs 8.
15. **Team spaces on DorkOS Cloud.** Needs 12 and 13.
16. **One space model, two stores, one proof they agree** ([the space side](#3-the-space-side), steps 3 and 4). Needs 12. `work_links` gets its contract with the rest (DOR-5139).
17. **One message system** ([Conversations](#6-conversations-and-delivery)). Needs 5, for delivery records.
18. **Playbooks** ([Conversations](#6-conversations-and-delivery)): a person picks how a team of agents works, and DorkOS holds the rules (epic DOR-5156; the spec is DOR-5181). Needs 4 and 6 (every act of working together is a capability on every runtime, behind one gate), 5 (the turn port and the run record) and 17 (every chat is a conversation, so work can move). The first three playbooks are DorkOS's own. Spec `specs/playbooks/`; stage 1 needs step 6's C9b, C10, C11 and C12c, step 5's T9, T10 and T15, and item 17's MS2 and MS3 for the seat a placed thread works in; stage 2, moving work, needs step 5's T6 and item 17's MS12 and MS19.
19. **Publish and share** ([Publish and share](#14-publish-and-share)): a mini app or a doc published as a page on DorkOS Publish, a service of its own; a published mini app is a live app. Its first stage needs only DorkOS Publish's contract and the service, which stand apart from the app; the app as a client needs 1 and 2 (capabilities and a reference kind); sharing with a space's members also needs 12 and a space with more than one person (11 or 15). Beside 14 to 18. Built: the first stage on DorkOS Publish, its MCP server, and the app as a client (v0.152.0), with sharing by password and by link. Adding people to a page's list from the app is DOR-5714.

**Engineering tracks around the list.**

- **Server boundaries** (DOR-4921): the `services/*` boundary rule and the four kernels. Before step 6, because the computer-entry wall needs a ratchet to stand on.
- **Spaces and Cloud seams** (DOR-4953): member checks are step 12; one Cloud client (DOR-4955) and served flags (DOR-4956) whenever free.
- **Shared and the ports** (DOR-4930): the Transport split before the generated client spreads, so each domain gets one generated slice.
- **One product, one folder** (DOR-4912) and **tooling** (DOR-4945): any time; they shorten later steps but block none. Tooling tickets are rechecked against the current pipeline first.
- **Prose into code** (DOR-4936): continuous; each rule moves into a check when the code it guards next changes.
- GraphQL (W7, DOR-4973) is the last projection, and only when an outside SDK needs it.

**Decided by.** ADR `261124-150515` (one list, ordered by need); the steps' own records as cited in each section.

## 13. What is retired

If you see one of these stated as the plan, it is out of date.

| Retired                                                                                                                              | Retired by                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Launch dates, dated soft launches, "launch scope", "pre-launch"                                                                      | ADR `261124-150515`                                                          |
| "Before launch" or "after launch" as the reason for an order; week-by-week build tables                                              | ADR `261124-150515`                                                          |
| The December 8 freeze as a calendar date (it now ends with an event)                                                                 | ADR `261124-150515`                                                          |
| Project target dates, and "needs a target date" in the work order                                                                    | ADR `261124-150515` (amends `261122-161025`)                                 |
| The agent computer as the full server in a sealed role; three roles as three kinds of place                                          | ADR `261124-150516`                                                          |
| Relay as its own service; any service split by feature                                                                               | ADR `261124-150516`                                                          |
| Relay's Maildir as a permanent internal bus                                                                                          | ADR `261017-211859`, as decided on 2026-11-24                                |
| `packages/space`, or the space server's code moving to `apps/space`                                                                  | ADR `261122-173853`                                                          |
| Deprecation windows, `Sunset` headers and API aliases                                                                                | ADR `261123-170832`                                                          |
| Arming PRs by hand (`arm.sh`, arm-door, merge-tail arming)                                                                           | DOR-5124; PRs open with `scripts/open-pr.sh` and merge themselves when green | <!-- merge-wording-allow: table of retired things --> |
| New features as more domains inside the one server process when a mini app would do; "every new subsystem follows the Pulse pattern" | ADR `261124-150519` (supersedes `0017`)                                      |
| "In-flight turns are lost on restart"; the persistent process dying with DorkOS by design; held room triggers kept in memory         | ADR `261124-150517` (amends `0264`, `260812-134510`, `260818-234541`)        |
| Authorizing terminal effects from cleanup evidence (proposed, never adopted)                                                         | ADR `261124-150517` (supersedes `260929-140932`)                             |
| A2A as a gateway that publishes to Relay                                                                                             | ADR `261124-150518` (supersedes archived `0175`)                             |
| A second gate for hand-registered tools; holding how agents work together in one runtime's hooks or in a sentence of code            | ADR `261124-152801`                                                          |
| "The space's page stays what it is": the space pages as a second app for good                                                        | ADR `261231-025238`                                                          |
| A Spaces password as a lasting way in on the site DorkOS runs                                                                        | ADR `261231-025236`                                                          |
| "Continue with DorkOS" at the Mac as rejected                                                                                        | ADR `261231-025237` (changes one line of `261015-125850`)                    |
| The November 21 report's wave plan (Wave 0 to Wave 3) and its dates                                                                  | ADR `261124-150515`; the build order above replaces it                       |

## 14. Publish and share

**Today.** What agents make stays inside the DorkOS that made it. A mini app opens only in the app that installed it; its server half, when it has one, runs there in the server's own process by default, or as a limited process of its own when its manifest asks for one (`services/extensions/`, `services/extensions/isolation/`). The canvas shows a doc in a room to the room's members, and in a person's own chat to that person (`services/canvas/`); nothing serves either one to a person outside. Remote access is the owner's own way in to their app, not a way to publish. DorkOS Publish is live, for accounts with an active DorkOS plan: its contract is in `packages/cloud-api` (`publish.ts`, `publish-mcp.ts`), and the app is a client of it (`services/publishing/`, the Pages screen). A person or an agent publishes static pages and Markdown docs, and shares a page by password or by link. Each linked install holds one key of its own, from DorkOS Cloud (`cloud-publish-key.ts`). An agent outside DorkOS publishes through the Publish MCP server with an agent key. What the service holds, its limits and its rules for each page are ADR `261207-140705` rule 12.

**Target.** A person or an agent publishes a mini app or a doc as a **published page**: a saved, versioned copy with a link. A published mini app is a live app that anyone it is shared with can use, with no DorkOS of their own.

- **A copy, with versions.** Publishing saves a version; publishing again saves a new one under the same link. A viewer sees the newest unless the owner pinned one. The original is not synced to the page; live shared docs are their own item.
- **One home, always on.** A page lives on DorkOS Publish, a hosted service of its own, on the person's account. Later a DorkOS server a person runs can be a page's home by answering the same contract. A page has no second copy that drifts, and its owner can download it or take it down. Pages stay up while a person's DorkOS sleeps, so nothing wakes for a viewer. A person's DorkOS in the cloud holds no published page.
- **Private first.** A new page opens for its owner alone. Who else can open it is a set of ways in, and any one is enough: people on its list (single addresses, or a whole email domain), a password, or anyone with the link. A space's members and listing in public come later.
- **An agent may publish; an agent needs a yes to widen.** In DorkOS, publish, update, list and take down are capabilities, so the command line, the HTTP API and agent tools come from one definition; they make the copy, ask for the yes and record it, then call DorkOS Publish's contract. Widening who can open a page gives new access, so an agent needs a yes from the Owner or its manager. In DorkOS that yes is asked when a turn that read words from outside the team shares a page; any other turn runs at its agent's level. An agent outside DorkOS uses DorkOS Publish's own MCP server with an agent key, and the person who made the key chose what it may do: a key that may share needs no further yes (ADR `261125-183122`, amendment of 2026-12-22).
- **A live app, in a sealed box.** A published mini app's page half runs in the viewer's browser, on the page's own origin, under ADR `261207-140705` rule 12. The first stage runs no server code. From step 6 below, a server half runs on DorkOS Publish in a sealed box of its own, with its own data and its own limits. A published doc has no code.
- **None of the publisher's power.** From its box a published mini app cannot reach the publisher's private space, agents, connections, sign-ins or secrets. The publisher may grant it one named thing at a time when publishing. Whatever arrives through a grant is words from outside.
- **The viewer's own account for the viewer's own things.** A page that shows a viewer's own live data, or acts for them, uses the viewer's DorkOS and connections, with the viewer's yes.
- **A viewer can take a copy** into their own space. Code from someone else still needs a yes.

**How we get there.**

1. The contract: how a client publishes, updates, lists, sets who can open, pins and takes down a page on DorkOS Publish, in `packages/cloud-api` (DOR-5568). The cloud home's content host, its page report and its take-down command come out first (DOR-5569). Both contracts are merged; what they describe is live (step 2).
2. The service's first stage, on DorkOS Cloud's side: static pages and docs, versions under one link, and the three ways in. Live since 2026-12-11 for every account with an active DorkOS plan; sharing by link since 2026-12-17. The app can't add people to a page's list yet (DOR-5714). Sign-up from outside also waits on the Public Suffix List entry (ADR `261207-140705` rule 12). From the first day nobody publishes without an account, every page asks not to be indexed, and one switch takes a page or an account down.
3. DorkOS Publish's own MCP server, a thin layer over the contract, so an agent outside DorkOS can publish. Live, with agent keys made on the account site.
4. The app as a client: the capabilities make the copy, ask for the yes and write the audit record, then call the contract. Built (v0.152.0): a linked install gets its key from DorkOS Cloud, so a person with only a Mac publishes once they have an account with an active plan.
5. Sign-in with the hosted account replaces keys.
6. The sealed box: a published mini app's server half runs on DorkOS Publish, with its own data and limits.
7. Named grants: a published mini app reaches its publisher through one thing the publisher granted.
8. The viewer's side: the viewer's own account for the viewer's own things, and taking a copy.
9. Abuse controls, then sign-up from outside, then listing in public. A server a person runs answering the same contract is a later step with its own design.

**Open:** who owns a page an agent published or one made from a team space's doc; what the sealed box is built from and what it may reach. The specification settles each, and the operator decides.

**Decided by.** ADR `261125-183122` and its amendments of 2026-11-30 (pages live on DorkOS Publish) and 2026-12-22 (what the first stage was built as); ADR `261207-140705` rule 12 (what DorkOS Publish holds and how it serves a page). The cases it added on 2026-11-25 to `261015-042933`, `261124-194115` and `261125-113808` are withdrawn. It builds on `261006-235238`, `261122-173853` and `261124-150519`.

## Open questions

| Question                                                                                                                                                              | Who decides                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Whether the computer side runs as its own process on a Mac                                                                                                            | The own-process spike                                                         |
| The send capability's shapes                                                                                                                                          | Specified in `specs/send-to-an-agent/`; the operator confirms its §22 picks   |
| Internal folder names: "space" or "community"                                                                                                                         | The operator (DOR-4957)                                                       |
| Server domains as packages, or a lint ratchet only                                                                                                                    | The operator, once the ratchet shows the cost                                 |
| Recovery cap values                                                                                                                                                   | The turns owner, from real use                                                |
| The playbook's rule kinds, and how space, room and agent levels combine                                                                                               | Specified in `specs/playbooks/` (§4, §6); the operator confirms its §22 picks |
| The target names and kernels for the server's domains under the two sides                                                                                             | DOR-4921, then the operator                                                   |
| Who owns a published page, and what a published mini app's sealed box may reach                                                                                       | A spec, then the operator (ADR `261125-183122`)                               |
| Whether the full server without its web app, with a public client library, is a supported product, and its place in the order                                         | The operator, after step 21's proof passes                                    |
| Whether an outside app may act as a signed-in person, and how it signs in (beside ADR `261231-025237`)                                                                | The operator, after Security's threat model                                   |
| Whether the canvas leaves the turn port (`CanvasSeat` in `packages/shared/src/space-turn-port.ts`), with saved documents apart from commands that need an open window | The turns owner proposes; an ADR decides                                      |
