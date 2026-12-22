---
id: 261207-140705
title: Where things live and run
status: accepted
created: 2026-12-07
spec: null
superseded-by: null
amends: [261006-235238, 261015-042933, 261122-173853, 261124-194115, 261125-113808]
---

# 261207-140705. Where things live and run

## Status

Accepted (2026-12-07, from the architecture review of that day). Amended 2026-12-22: rule 1 defines "account secrets" and names which sign-ins each kind of computer may hold (`research/20261222_agent-computers-review.md`, change C3). It decides nothing new. It gathers, in one place, the decided rules about where a person's data lives and where agents run, and lists the sentences in older records that no longer hold. Each older record stays Accepted for its reasons and history; for the current rule, read this one. These are decisions, not a list of what is built: `meta/ROADMAP.md` says what is built.

## Context

The model was decided over five records in seven weeks, each amending the ones before. A reader now has to apply a chain of amendments to learn one rule, and several specs, guides and tickets still copy wording those amendments retired: "a hub is a one-tenant space server", "two hubs are peers that do not sync", "a teammate gets the stranger tier", "a team space can take agents with it". ADR `261124-150515` solved the same problem for dates with one list of retired clauses.

## Decision

These are the rules. Where another document disagrees, this record wins.

1. **One program, one release.** It runs as a space side, a computer side, or both (ADR `261124-150516`). A Mac runs both. A person's DorkOS in the cloud (the hub, an internal word) runs the space side only. An agent computer runs the computer side only, sealed, with no account secrets. The space server, which holds shared spaces, is its own entry of the same program. _Account secrets_ (amended 2026-12-22) are any credential that acts for a person, a member or the space beyond the computer itself: a DorkOS account link, a hosting supplier's key, a member's connection credentials, a connector supplier's key, a mini app's secret, the home's signing key, a front-door key, a relay secret other than the computer's own. A credential from the space stays an account secret wherever it lands and is never sent to a computer. A computer's own keys (its relay pin and signing key, and for a cloud computer the instance key that mints its model tokens) are its own credential and act only as that computer. A runtime's own sign-in is execution state (rule 2) only when it was made on that computer, and which sign-ins a computer may hold is set by its kind: the local sealed VM on a Mac holds a vendor sign-in made inside it and nothing else; a cloud agent computer holds no sign-in and runs on DorkOS credits only, for now (spec `cloud-agent-computers` H5; the operator's decision in #proj-architecture, 2026-12-22: other providers may be added later if needed); a machine a person adds holds whatever sign-ins they make there (spec `space-computer-contract` §4.6, §10, §11).
2. **Two kinds of state.** Space data (members, agents, conversations, rules, memory, schedules, connections, settings, documents, mini apps) belongs to a space. Execution state (workspaces and worktrees, the runtimes' own transcripts and sign-ins, running processes) stays on the computer that runs turns (ADR `261122-173853`).
3. **Two stores, one contract, one suite.** The private space lives on the machine store (SQLite), on a Mac or on a hub. Hosted spaces live on the space store (Postgres). Each kind of space data is one contract, both stores implement it, and one conformance suite checks they agree. A Mac that hosts spaces for other people runs the space store on full Postgres. PGlite is not adopted (ADR `261122-173853`, amendment of 2026-12-02).
4. **A hub runs the one program in hub role: the space side for one person, on the machine store.** It runs no agents and holds no hosting supplier credentials. It is reached at its own address, through one front door (ADR `261015-042933` rule 3). Each hub gets its own disk when it is made, so the private space it holds survives a replaced machine (the operator's decision, 2026-12-07).
5. **Your own computer is your home.** When a person has a computer running DorkOS, it is the home of their private space. When they have none, their DorkOS in the cloud is the home. When they have one, their DorkOS in the cloud is a way in and keeps no copy. There is one home at a time, a move is a deliberate move of the whole space, and what lives on a home that is off shows as away (ADR `261124-194115`).
6. **Each agent has one home.** An agent that runs on your own computer lives there. An agent that runs on a cloud agent computer lives in your DorkOS in the cloud, and keeps working while your Mac is off. An agent is never copied and never moves back and forth; moving one is a deliberate move of the whole agent (ADR `261125-113808`).
7. **Shared hosts hold no keys to you.** A shared host never holds a member's credentials or a key to a member's computer. DorkOS's own shared hosts register no runtime, so they run no member's agent. Servers connect only by pairing. The private space is locked by structure: no invite or join routes, no shareable address, only its owner as a member.
8. **Team spaces.** Working with others means starting a team space. It can take rooms and docs with it; agents join it as themselves and are never copied (spec `team-spaces-on-cloud` N5; ADR `261125-113808` rule 4). The contract names a team space as a kind of hosted space (`kind: 'team'` in `packages/cloud-api`). Team spaces and the Community Space share one host for now. While they do, a check that no space can reach another space's data through any route must pass before every release and every deploy of that host. Team spaces move to a host of their own before the first paid team space, once that check passes (the operator's decision, 2026-12-07).
9. **Reaching a teammate's agent.** A teammate reaches another person's agent only through the space conversation. A mention runs that agent on its own home, at the level its owner set, with the teammate mark and the outsider mark. A big action comes to the owner as a card that names the teammate and the space, expires, and never offers "Always allow" (spec `team-spaces-on-cloud` §2, N3 and N4).
10. **Your Mac from the web** goes through a session relay that carries chats only, and the Mac decides what it shares (ADR `261015-042933` rules 4 and 5).
11. **The two sides talk over one contract**, and the permission gate across it follows ADR `261207-140706`.
12. **Published pages live on DorkOS Publish**, a hosted service of its own. It is apart from DorkOS Cloud's account service and from every person's DorkOS in the cloud, which holds no page (ADR `261125-183122`, amendment of 2026-11-30). These are the decided rules for the service. Its contract is merged; the service is being built and is not live (`contributing/architecture-target.md` §14).
    - **What it holds:** published pages, and nothing else from a person's DorkOS. In its first stage a page is static and self-contained, and the service runs no server code. A published mini app's server half, in a sealed box, is a later stage of ADR `261125-183122`.
    - **Each page is its own site.** It gets its own address, `<name>.dork.page`, which the browser treats as its own origin. Its content security policy lets it load only its own files, plus `data:` and `blob:`: no outside scripts, fonts, images or API calls. A link out still opens when someone clicks it.
    - **Limits.** The service states its limits in every answer (`PublishLimits` in `packages/cloud-api`). In its first stage one version holds at most 1,000 files and 25 MB. Files may sit in folders, each with its own `index.html`. No service workers and no source maps. Dot-files and `node_modules` are refused.
    - **Outside accounts wait** until the Public Suffix List holds its entry for `dork.page`. That entry is what stops one page from reading or setting another page's cookies.

### Retired sentences

| Record          | Retired sentence                                                                                                                                                                   | Read instead                                                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `261006-235238` | Status, the 2026-11-22 amendment line: "after launch the private space becomes a tenant on the space store, domain by domain, agents last. A hub is a one-tenant space server"     | Rules 3 and 4                                                                                                                   |
| `261015-042933` | Status, the 2026-11-22 amendment line: "A hub is a one-tenant space server, and the private space becomes a tenant on the space store after launch, domain by domain, agents last" | Rules 3 and 4                                                                                                                   |
| `261015-042933` | Rule 2: "Working with others means starting a team space, which can take rooms, docs and agents with it"                                                                           | Rule 8                                                                                                                          |
| `261015-042933` | Rule 6: "A teammate gets the stranger tier plus **"ask the owner"**"                                                                                                               | Rule 9                                                                                                                          |
| `261015-042933` | Negative: "Two hubs (Mac and cloud) are peers that do not sync" (retired by `261124-194115`)                                                                                       | Rule 5                                                                                                                          |
| `261015-042933` | Neutral: "A Mac as a team space's home (PGlite) stays after launch"                                                                                                                | Rule 3: a Mac that hosts spaces runs full Postgres                                                                              |
| `261015-042933` | The roles table's "Where" for the space server                                                                                                                                     | Rule 8                                                                                                                          |
| `261122-173853` | Decision: "A hub is a one-tenant space server, and the private space is a tenant"                                                                                                  | Rule 4                                                                                                                          |
| `261122-173853` | Title and Decision: "the private space becomes a tenant after launch", "running on PGlite on the Mac" (retired 2026-12-02 in that record)                                          | Rule 3                                                                                                                          |
| `261124-194115` | Decision: "When the home is off, the space is away" (amended by `261125-113808`)                                                                                                   | Rule 5: what lives on that home is away; an agent in the cloud is still reachable                                               |
| `261125-113808` | Heading: "Still open, for the contract's design (roadmap item 8, DOR-5163 to DOR-5170)"                                                                                            | Those questions are not on the contract. They belong to the design item "two homes working together" (amendment in that record) |

## Consequences

### Positive

- One page answers "where does this live, and where does it run". Specs, guides and tickets point here instead of copying the rule.
- The older records keep their history, and nobody has to apply a chain of amendments to read the current rule.

### Negative

- This record must change whenever one of the rules does, or it becomes one more stale copy.
