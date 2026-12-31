---
id: 261122-173853
title: One space model on the space store; a space holds its members' data, a computer holds execution state; the private space becomes a tenant after launch
status: accepted
created: 2026-11-22
spec: server-merge
superseded-by: null
amends: [261018-124422]
---

# 261122-173853. One space model on the space store; a space holds its members' data, a computer holds execution state; the private space becomes a tenant after launch

> **Current rules:** ADR [261207-140705](261207-140705-where-things-live-and-run.md) holds the rules that stand today for where things live and run, and lists the sentences here that are retired.

## Status

Accepted (operator decision, 2026-11-22: "go with changes", on the adversarial review of the "one space core, two storage plugs" plan, then revised the same day after Dorian rejected "SQLite keeps agents, sessions, runtimes, connections, settings" as Mac-only data).

**Amended by** [261124-150515](261124-150515-sequence-work-for-the-best-product-not-toward-dates.md) (accepted 2026-11-24): "after launch" is retired as the gate on the private space becoming a tenant ("We will carry out server-merge D8 after launch"). The order stands: the shared HTTP kit, the member checks, the PGlite measurement and its gates, then the move one area at a time, agents last. The freeze ("before the December 8 Community launch") now holds until the Community Space has opened and its opening checks are green, and then it ends.

**Amended by** [261124-150516](261124-150516-space-side-and-computer-side-one-contract-two-entries.md) (accepted 2026-11-24): "Which servers register a runtime is a role setting read once (`lib/server-role.ts`)" becomes "which entries are on" (the space side, the computer side). The two kinds of state stand, and that record gives them a home in the code. Gate G4 (one role predicate) stands until the entries replace the scattered role checks.

**Amended by** [261231-025238](261231-025238-one-app-a-spaces-only-build-replaces-the-space-pages.md) (accepted 2026-12-30; planned, not built): narrows "`CommunityAdapter` is the only way the app reads any space, local or remote" to the app with a DorkOS server behind it (a Mac, or a person's DorkOS on the web). A spaces-only build of the app, served by a Space server, will read that server directly over the same wire contract. Everything else here stands, the gates included.

**Amended in this record, 2026-12-02** (see [the amendment](#amendment-2026-12-02-the-private-space-stays-on-the-machine-store-one-contract-two-stores-one-suite) at the end): the private space stays on the machine store. It does not become a tenant on the space store, and PGlite is not adopted. One model still holds, now through one contract for each kind of space data, two stores behind it, and one conformance suite both must pass. This retires: the title's "the private space becomes a tenant after launch"; in the Decision, "running on PGlite on the Mac" and "the private space is a tenant"; the Amends bullet's "second use: the private space moves onto the same store"; D2's move of space data off the machine store, for the private space; order steps 3 to 5 as written; the third Positive bullet (synchronous calls retiring as domains move); and Negative bullets 1 (its "ticket naming its move" clause), 2 and 3. Added 2026-12-07: the Decision's "A hub is a one-tenant space server" (amendment point 1).

**Amends** (each stays Accepted):

- [261018-124422](261018-124422-one-program-before-launch.md): its step 7 placement stands and is now the only placement. Its neutral note "a Mac hosting spaces (step 9, PGlite) stays after launch" gains a gate (a PGlite measurement on a real Mac) and a second use: the private space moves onto the same store. Everything else stands.
- Spec [`server-merge`](../specs/archive/server-merge/02-specification.md) decision **D8** ("the space store's model becomes the one model after launch") is confirmed and given an order and an end state.
- **D2** stands in form (two stores, no layer over both) and is amended in substance: the machine store holds execution-bound state (workspaces, runtime transcripts and sign-ins, processes); the space store holds space data, agents included. The hub role already keeps agents with no runtime (`apps/server/src/startup/runtimes.ts:93-101`; `specs/archive/everything-is-a-space/design-agent-computers.md:17-25`).
- **D4** and port rule 4 stand as a port rule and a hosting policy; see Decision.

**Retired, never adopted:**

- The "one space core with two storage plugs" plan (one shared room core over SQLite on the Mac and Postgres on a space server).
- Research S1 and challenge 1 in [`research/20261121_architecture-target-design.md`](../research/20261121_architecture-target-design.md): `apps/space` owning the space server's source.
- A `packages/space` core package.

## Context

DorkOS has two room systems. The Mac's rooms (`apps/server/src/services/rooms`, SQLite) serve one owner and run agent turns. The space server (`apps/server/src/services/spaces`, Postgres) serves many people with roles, invites, moderation and erasure, and runs no turns. Both sit behind one port, `CommunityAdapter`, and one wire contract, `@dorkos/shared/community-wire`. A plan to merge them into one core with two storage plugs would break D2. `RoomStore` is synchronous, and about 4,200 synchronous query calls across the server assume it. The space code relies on what SQLite does not have: `LISTEN/NOTIFY` for live streams, message numbering by a trigger at commit, and row locks. The hub already holds agents, memory, schedules, connections and settings and runs no turn, which shows those are space data, not execution state. Three placements for the space code had also been proposed in five weeks, which confuses every developer and reviewer.

## Decision

We will have **one model for a space: the space store's model** (`services/spaces`, Postgres). We will carry out server-merge D8 after launch. After launch, the private space on a person's computer becomes a tenant on that store, running on PGlite on the Mac. PGlite is adopted only after a measurement ticket on a real Mac passes (startup time, memory, write speed, bundle size), plus two more gates: startup to first reply on a cold Mac within PRINCIPLES 5's minute, and permission-gate reads (`agent.json`) no slower than today's file read; if the second fails, identity stays file-first (ADR-0043) with the store as its index. If PGlite fails, full Postgres is used only by people who host spaces, and the private space stays on the Mac's store until a store that passes exists.

**Two kinds of state, not two kinds of place.** Space data is members, agents, conversations, rules, memory, schedules, connections, settings, documents and extensions. Execution state is workspaces, runtime transcripts and sign-ins, and running processes. A space holds space data; the computer that runs turns holds execution state. Connections, provider keys and settings are owner-trusted space data: they live on the owner's hub or Mac, never on a shared host. D2's split moves to that line. The machine store keeps execution state and stays synchronous. No layer hides which store is underneath, and there is no storage plug. Anything a private space offers, every space offers, because it is built on space data; the only things a space cannot offer are those bound to a particular computer. A hub is a one-tenant space server, and the private space is a tenant.

**Who runs a turn.** The conversation port carries no turn (port rule 4). Which servers register a runtime is a role setting read once (`lib/server-role.ts`); DorkOS's shared hosts register none. A self-hoster may run one process in both roles. What never changes: a shared host holds no member's credentials and no key to a member's computer, and the permission gate reads the agent's identity on a server its owner trusts.

**Until then,** the Mac's `services/rooms` is the agent computer's local store, and `CommunityAdapter` is the only way the app reads any space, local or remote.

**Placement.** The space code stays in `apps/server/src/services/spaces` (ADR 261018-124422 step 7). `apps/space` keeps only the image, the migrations and the test tiers.

**Gates, now.** The import wall between `rooms` and `spaces` already exists (`apps/server/eslint-rules/space-boundary.js`, both directions) and stays. Four gates join it, each a test or lint rule with no product code:

- **G1. One wire.** Every body a room or space route returns is shaped by a schema from `@dorkos/shared/community-wire` (or its admin and private siblings). It starts as a ratchet at today's count.
- **G2. Table placement.** No new SQLite table outside `packages/db/src/schema`, and no new Postgres table outside the space schema and `apps/space/migrations`. A new room-like table needs an allowlist entry with a reason.
- **G3. Capability first.** A new `CommunityAdapter` method or capability flag lands with a `communityConformance` case before any backend implements it.
- **G4. One role predicate.** Role checks go through `role-checks.ts`, so "this host runs agents" stays one predicate (research S5).

**Freeze.** Nothing under `services/spaces`, `apps/space`, `packages/shared/src/community-wire*` or `services/spaces/migrate.ts` changes for this work before the December 8 Community launch.

**Order after launch:**

1. A shared HTTP kit, so the two request chains share plumbing (research S2).
2. D8: the Mac's owner checks (`readOwnerAccount`, `isInstallOwner`) become per-space member checks ("may this member do this in this space").
3. The PGlite measurement, then PGlite under the space store on a Mac.
4. The private tenant moves onto that store, domain by domain (rooms, canvas, schedules, connections, settings, memory index, then agents), each going async as it moves.
5. `services/rooms` shrinks to execution concerns: turn dispatch, seats, worktrees and bridges; canvas moves with the tenant.

The UI follows the hub (ADR 261015-042933), not the store; one model does not mean rewriting the in-app rooms UI.

## Consequences

### Positive

- One answer to "what is a space": the model that already handles strangers, many spaces, roles, bans and erasure.
- Nothing is Mac-only by design. The same feature set reaches the private space, team spaces and self-hosted spaces, and "hosted spaces run no agents" is one role setting, not a second architecture.
- No all-at-once async rewrite of the Mac server. The synchronous calls retire one domain at a time as each domain becomes space data; what stays machine-bound stays synchronous.
- One placement for the space code, with the other two named as retired, so nobody starts `packages/space` or moves code into `apps/space/src`.
- The gates check things code can check (one wire schema, where tables live, conformance first, one role predicate) instead of a rule against "building things twice" that no linter can enforce.
- Nothing touches the December 8 image, its migrations or its compatibility id.

### Negative

- Two room systems live side by side until after launch. Until the move, a feature built on the Mac's store is private-space-only; nothing new may be built that way without a ticket naming its move.
- The private tenant's move is larger than rooms: agents, schedules, connections and settings go with it, and each goes async.
- The private space's move is a real data move: ULID ids and ISO times on SQLite become uuids and timestamps on the space store, and about 120 server files read the room tables directly.
- PGlite on the Mac is unproven. If it fails its gates, the private space stays on the Mac's store longer, and full Postgres is used only by people who host spaces.
- The research S1 benefits (one folder for the space server, fewer Docker and turbo special cases) are given up.
- G1 starts as a ratchet, so existing room routes that do not use the wire schemas stay that way until someone moves them.

## Amendment (2026-12-02): the private space stays on the machine store; one contract, two stores, one suite

Operator decision, 2026-12-02. After the PGlite measurement's first findings (DOR-5402), the architect put two options to the operator: keep the private space on today's store and hold the two stores equal with one contract and one suite, or move onto PGlite anyway. The operator chose the first. The rest of this record stands, except as below.

**What the measurement found.** These come from the checks run so far. DOR-5402 holds the details; its timed runs are still to be recorded there, and they do not reopen this choice on their own (point 7 says what does).

- As shipped, PGlite 0.5.8 on Node never syncs its files to disk. Today's store makes two promises: a power cut never damages it, and a crash of the program loses nothing it has acknowledged. No PGlite setting keeps both on its own. One does only if DorkOS adds a sync hook and a timed checkpoint and keeps that code beside PGlite as its own.
- PGlite takes one connection. The space store assumes more than one: a live listener on its own connection, exports that hold a second one, and workers that skip locked rows. The measurement also found that an admitted sign-up asked the pool for a second connection while its transaction held the first, so on one connection it waited on itself. DOR-5514 fixed that one; it shows how much of the space store assumes more than one connection.
- It is a young dependency, and it would hold a person's home.

Tuning removes none of these. The other ways out were worse: our own fixes stacked on a one-connection engine, a rewrite of most of the space store for SQLite while the space code is frozen, or a full Postgres program on every Mac, which breaks the rule on new processes.

1. **The private space stays on the machine store.** `services/rooms` and `packages/db` (SQLite) keep the private space's data, on a Mac or on a hub for a person with no computer. It does not become a tenant on the space store, and PGlite is not adopted. This is what the Decision already said to do if PGlite did not pass: "the private space stays on the Mac's store until a store that passes exists". So the Decision's "A hub is a one-tenant space server" is retired too. A hub runs the one program in hub role: the space side for one person, on the machine store. _(Added 2026-12-07, ADR [261207-140705](261207-140705-where-things-live-and-run.md).)_
2. **One model, held by a contract instead of by one store.** For each kind of space data, the model is written once as a contract: its shapes, rules and operations. Two stores implement it: the machine store for the private space, and the space store for hosted spaces. One conformance suite runs against both and fails when they answer differently. A feature's rules, capabilities, agent behavior and screens are written once; only its tables and queries are written twice. Rooms already work this way: `CommunityAdapter`, with `communityConformance` run against both stores. The member checks' directory port (DOR-5150) has the same shape but one implementation so far; its space-store half and a shared suite come later. Because the space store is not synchronous, a contract over both stores returns promises, as `CommunityAdapter` does.
3. **This is not the retired "two storage plugs" plan.** That plan put one shared room core over both stores. Here each store keeps its own code and its own queries: the machine store stays synchronous, and the space store stays hand-written Postgres. What they share is the contract above them and the suite that proves they agree. D2 stands in form: two stores, and no layer that hides which one is underneath. Its line, as this record moved it, changes back for the private space: the machine store holds the private space's space data as well as execution state, and the space store holds hosted spaces.
4. **Gate G3 widens.** Today a new `CommunityAdapter` method lands with a conformance case first. From now, a new kind of space data lands with its contract and a conformance case, and the machine store passes it. While the freeze on the space code holds, the space store's half waits, and the pull request names the ticket that adds it. This replaces "nothing new may be built that way without a ticket naming its move" (Negative, above). `REVIEW.md` checks it until a lint or test does.
5. **The order changes.** Steps 1 and 2 stand. Step 3 ends at the measurement: PGlite is not put under the space store. Step 4 becomes: one kind of space data at a time gets its contract and its suite over both stores, in the same order (rooms first, since their contract and suite exist; then canvas, schedules, connections, settings, the memory index, and agents last). Step 5 is retired: `services/rooms` keeps the private space's data. No private space's data moves, so no ids or times are converted. Tickets and specs written for the move (under DOR-2874, the work graph's DOR-5139, and the specs that ask for "a ticket naming its move") are re-read against this before they are built (DOR-5641).
6. **What stands.** The two kinds of state. "Nothing is Mac-only by design", now kept by the contract and its suite instead of by one store. Gates G1, G2 and G4, the import wall, the placement, and the freeze until the Community Space opens. A shared host never holds a member's credentials. A Mac that hosts spaces for other people runs the space store on full Postgres, as the Decision already said for the case where PGlite fails.
7. **PGlite is watched, not adopted.** Upstream work to give PGlite more than one connection (a draft pull request, #1054 in its repository) is watched. When a PGlite release ships more than one connection, the same measurement runs again; its scripts and pass marks are kept on the branch `research/dor-5402-pglite-measure`. Adopting it then takes a new decision.

### Consequences of the amendment

- **Positive:** no existing private space's data moves. No young dependency holds a person's home. The machine store keeps the durability it has today.
- **Negative:** each kind of space data has two implementations to keep equal. The suite is what keeps them honest, so a gap in the suite is a gap in the promise. Building a feature's data layer twice is a real cost, smaller than building the feature twice.
