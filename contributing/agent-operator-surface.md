# Agent-Operator Surface

## Overview

DorkOS agents are co-workers, not just chat partners: they can **operate DorkOS itself**. They read the activity feed, edit their own persona, change your settings, and install marketplace packages. This guide is the internal map of that agent-facing surface: how a capability is declared once and projected onto every surface an agent can reach, where the pieces live, and how to add a new capability.

The one idea that explains the rest is the **Capability Registry**. A service domain declares a capability exactly once with `defineCapability` (id, model-facing description, permission tier, Zod input/output, a transport-neutral `invoke` handler, and the surfaces it projects onto). From that single declaration DorkOS generates:

- the **in-session MCP tool** (the `dorkos` server an agent reaches from inside a claude-code session),
- the **external MCP tool** (the `/mcp` HTTP server for external MCP clients),
- the **OpenAPI path** (so the capability shows up in `/api/docs`),
- the **self-description catalog** (`GET /api/capabilities/catalog`, the `list_capabilities` MCP tool, and `dorkos capabilities`).

Claude Code receives DorkOS tools in-process. Agent-bound Codex and OpenCode turns receive them through the authenticated runtime listener (`runtimes/shared/dorkos-mcp-injection.ts`). Agents prefer those injected tools. A verified CLI invocation can also reach registry capabilities through `dorkos call <capability-id>`; the catalog is still only the registry subset. See [The CLI surface](#the-cli-surface).

### The catalog is a subset, and every doc about it has to say so

The registry carries the capabilities composed by `dorkos-registry.ts`. Their available surfaces depend on the domains and dependencies installed at boot. Every DorkOS tool is a capability, in the catalog and reachable through `dorkos call`; none is registered by hand any more.

**Every tool carries a tier.** Each capability declares its own, enforced by `enforceCapabilityTier` inside `registry.invoke`. Keep catalog membership separate from permission enforcement, and read live definitions rather than copying tool totals.

`list_capabilities` says this in its own description, and a drift guard in `__tests__/capabilities-domain.test.ts` asserts each named family is genuinely absent from the composed registry, so the caveat self-retires: migrate a family and the guard fails, forcing the sentence out rather than leaving a now-false claim in the highest-traffic model-facing text in the product.

**Treat this as a recurring-defect zone, not a settled fact.** The construction "everything you can do" / "every capability" / "reaches every action" has been written about this catalog and corrected **eight separate times** across this program, because each round fixed the instance it was shown and missed the others. Two of those eight were introduced by the branch whose whole job was removing the other six. When you touch any of it, grep the construction rather than the wording, across `docs/`, `apps/site/`, `contributing/`, `README*`, and `changelog/unreleased/`. The canonical corrected phrasing lives in `capabilities-domain.ts`; reuse it instead of inventing a new one. Delete the caveat when those domains migrate, not before.

**Grepping body prose is not enough, and this is what the eight instances actually taught.** Half of them lived where a body-prose grep does not look, and each is a higher-traffic surface than the paragraph it contradicted:

| Surface                               | Why it hides                                                                                                                                                                                                                                               | Where it bit                                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| MDX frontmatter `description:`        | Not prose; becomes `<meta name="description">`, the search snippet, the sidebar hover, and the text Fumadocs feeds to `llms.txt`. A model ingests it and never reads the correction.                                                                       | `docs/guides/action-approvals.mdx:3`                                                               |
| `<Card>` blurbs in Next-steps blocks  | Reads as navigation, not as a claim; sits 35 lines below the corrected bullet in the same file.                                                                                                                                                            | `docs/guides/operating-dorkos.mdx:88`                                                              |
| Marketing data objects                | `apps/site/.../features.ts` is a `.ts` file, so a docs-shaped grep skips it, and its `tagline` / `description` / `benefits` publish to dorkos.ai.                                                                                                          | `features.ts` `agent-attribution`                                                                  |
| JSX string props and inline captions  | Copy inside a component, often a one-line caption under a hero. The home page now keeps its words in a data module and hands them to JSX as props, so neither a prose grep nor a JSX grep sees the claim.                                                  | `_components/copy.ts`, gated by `_components/__tests__/home-copy.test.ts`                          |
| Skill-pack prose in template literals | `packages/operating-skills/src/skills/*.ts` reads as code, so nobody looks, but `seedOperatingSkills` writes it into every new agent's `.agents/skills/` and DorkBot's. A false claim here reaches every agent in the product before it reaches any human. | `scheduling-tasks.ts` told every agent that `tasks_delete` "carries no gate of its own" (DOR-509). |

So the check is: grep the construction across `**/*.{md,mdx,ts,tsx,json}`, then **separately** read every frontmatter `description:`, every `<Card>` blurb, every string field of the marketing feature entry, and the skill-pack template literals for whatever you just corrected. The hedge you wrote in the body has to be carried into all five, or you have moved the false claim rather than removed it.

`.json` is in that glob for one generated file: `docs/api/openapi.json:11383` embeds the `list_capabilities` description verbatim, as does `docs/api/api/capabilities/catalog/get.mdx:18`. Both derive from `capabilities-domain.ts`, so they are correct exactly as long as their source is, and neither is ever hand-edited. The glob is there to catch the case where they have drifted from it.

### The other half: implemented controls nobody can reach

A grep finds sentences. It does not find the second failure mode this program produced three times, where a corrected sentence leaves its **premise** standing in the bullet beside it: copy describing a control the code implements correctly but exposes to nobody. All three sentences sat in one paragraph of one changelog fragment, and they trace to only **two** inert affordances rather than to careless wording, which is the point:

| Inert affordance (then)                                 | What the copy implied                                                                                                   | Where it stands now                                                                                                           |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `tierCeiling` (no setter)                               | "Every agent can be limited to what it may do", and separately "DorkOS decides what an agent may do based on who it is" | Retired and refused (see below)                                                                                               |
| `AgentIdentityService.revoke` (zero production callers) | "a shut-off agent still trying"                                                                                         | Called when an agent is unregistered (`services/core/agent-identity/unregister-cascade.ts`), audited as `agent_token.revoked` |

At the time, nothing in production set a ceiling or revoked a token: a token stopped being accepted only by expiry (7 days idle, 30 absolute) or by being malformed. Unregistering an agent now revokes its tokens.

The useful property is that this class is **bounded by the number of implemented-but-unexposed controls, not by the number of sentences**. So the check is not another grep. Before writing user-facing copy about a subsystem, enumerate the affordances it implements but does not expose (a method with no route, tool, CLI verb, or client caller), and confirm no copy anywhere describes them as available to the reader. For the identity module that enumeration is closed: `tierCeiling` and `revoke` were the only two, one is retired and the other is wired, and both are named above so the next writer inherits the list rather than rediscovering it.

Knowing what you can do is the other half of the surface: see [The awareness surface](#the-awareness-surface).

Everything above used to be hand-registered (a descriptor here, a CLI handler there, a `tool-security` entry). Phase 2 replaced that with the registry, so forgetting a surface is no longer possible: a single declaration lights them all up, and the [conformance suite](#the-conformance-suite) fails CI if a projection ever drifts. The [Phase 1 history](#phase-1-history) note at the end records what changed.

**Pair this guide with:**

- [spec `capability-registry`](../specs/capability-registry/02-specification.md): the registry design this surface implements.
- [spec `agents-as-operators`](../specs/agents-as-operators/02-specification.md): phase 1, the operator/marketplace capabilities and the frozen tool-name contracts.
- [research: agents as first-class operators](../research/20260722_agents-as-first-class-operators.md): the analysis that motivated the surface and the registry.
- [`contributing/adding-a-runtime.md`](adding-a-runtime.md): runtime-specific MCP injection and the runtime-neutral capability contract.
- The user-facing guides [Your agents can operate DorkOS](../docs/guides/operating-dorkos.mdx) and [Action Approvals](../docs/guides/action-approvals.mdx), plus the [CLI reference](../docs/guides/cli-usage.mdx#operator-commands).

## Key files

| Concept                                       | Location                                                                                                                                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability declaration (`defineCapability`)   | `apps/server/src/services/core/capabilities/capability-definition.ts`                                                                                       |
| Registry composition + catalog                | `apps/server/src/services/core/capabilities/registry.ts`                                                                                                    |
| Composition root (boot + docs)                | `apps/server/src/services/core/self-description/dorkos-registry.ts`                                                                                         |
| Serializable catalog types (shared)           | `packages/shared/src/capabilities.ts`                                                                                                                       |
| MCP projection (transport-neutral)            | `apps/server/src/services/core/capabilities/mcp-projection.ts`                                                                                              |
| Advertised object recovery                    | `apps/server/src/services/core/capabilities/input-projection.ts`                                                                                            |
| Extension input checks                        | `packages/extension-api/src/tool-check.ts`                                                                                                                  |
| Real SDK schema and authority proof           | `apps/server/src/services/runtimes/claude-code/mcp-tools/__tests__/`                                                                                        |
| In-session MCP adapter                        | `apps/server/src/startup/agent-tool-reach/in-session-tools.ts` (Claude Code's SDK glue: `apps/server/src/services/runtimes/claude-code/mcp-tools/index.ts`) |
| External MCP adapter                          | `apps/server/src/services/core/external-mcp/capability-mcp-tools.ts`                                                                                        |
| OpenAPI projection                            | `apps/server/src/services/core/capabilities/openapi-projection.ts`                                                                                          |
| Self-description domain (`list_capabilities`) | `apps/server/src/services/core/self-description/capabilities-domain.ts`                                                                                     |
| Operator domain capabilities                  | `apps/server/src/services/core/operator/operator-capabilities.ts`                                                                                           |
| Marketplace domain capabilities               | `apps/server/src/services/marketplace-mcp/marketplace-capabilities.ts`                                                                                      |
| Read-only carve-out (derived + legacy)        | `apps/server/src/services/core/external-mcp/tool-security.ts`                                                                                               |
| Invoke route (`dorkos call` backend)          | `apps/server/src/routes/capabilities-invoke.ts`                                                                                                             |
| REST mount (every `http` surface)             | `apps/server/src/routes/capability-http.ts`                                                                                                                 |
| One dispatcher for both HTTP doors            | `apps/server/src/routes/capability-dispatch.ts`                                                                                                             |
| Catalog route                                 | `apps/server/src/routes/capabilities-catalog.ts`                                                                                                            |
| CLI: `capabilities` / `call`                  | `packages/cli/src/commands/{capabilities,call}.ts`                                                                                                          |
| CLI: operator verbs                           | `packages/cli/src/commands/{agent,task,activity,version}.ts`                                                                                                |
| Runtime-neutral context blocks                | `apps/server/src/services/runtimes/shared/agent-context.ts`                                                                                                 |
| `dorkos://` resources (both MCP servers)      | `apps/server/src/services/core/mcp-resources/`                                                                                                              |
| Identity token env seam                       | `apps/server/src/services/core/agent-identity/agent-token-env.ts`                                                                                           |
| Tier enforcement (the gate)                   | `apps/server/src/services/core/capabilities/tier-enforcement.ts`                                                                                            |
| Approval primitive                            | `apps/server/src/services/core/approvals/approval-service.ts`                                                                                               |
| Agent identity + token expiry                 | `apps/server/src/services/core/agent-identity/agent-identity-service.ts`                                                                                    |
| Gate audit → Activity                         | `apps/server/src/services/core/agent-identity/capability-gate-audit.ts`                                                                                     |
| Conformance suite                             | `packages/test-utils/src/capability-conformance.ts`                                                                                                         |
| Governance eval (behavioral proof)            | `packages/evals/src/suite/governance.ts`                                                                                                                    |

## How a capability projects

A `CapabilityDefinition` carries a `surfaces` object with three optional projections:

- `mcp`: the tool name, which server(s) advertise it (`in-session`, `external`, or both), an optional `readOnlyCarveOut` flag, and the two annotation hints (`openWorldHint`, `idempotentHint`) that a tier alone cannot express. External MCP and principal-bound Claude tools derive the other two hints (`readOnlyHint`, `destructiveHint`) from `tier`; ordinary Claude tools retain their exposure metadata without adding derived annotations.
- `cli`: a curated operator verb (and optional subcommand). Optional: a capability with no `cli` surface is still reachable through the generic `dorkos call`.
- `http`: a route. The generic mount (`routes/capability-http.ts`) serves it and the OpenAPI projection documents it, both from the one declaration: the method, the path (each `{segment}` fills an input field), and optionally `params`, `query` and `success`. See [Adding a New Endpoint](api-reference.md#adding-a-new-endpoint).

`composeDorkOsCapabilityRegistry` folds every domain into one immutable registry at boot and throws on any structural conflict (a duplicate id, a duplicate tool name, a duplicate CLI verb, a duplicate HTTP route, or an id not prefixed with its domain). The two MCP adapters, the HTTP mount and the OpenAPI projection then read that one registry, so a capability appears on every surface it declares with zero extra wiring.

### Ordinary MCP input schemas

Both ordinary MCP paths register the full `ZodObject` returned by `capabilityMcpInputObject`. It clones the advertised object with top-level strictness, preserves object refinements and field defaults, and adds `approvalToken` only when `canRaiseApproval` permits it. For a program's key on `/mcp`, that includes every tool its level can ask a person about. Nested JSON maps stay open according to their own declarations. The capability's executable `input` is never mutated.

`capabilityInputObject` peels outer preprocessing pipes only to recover the advertised object. The original executable schema stays on the registry, which parses before permission checks, approval hashing and execution. The shared MCP wrapper removes the retry token before that original parse. Do not introduce a second parsed-input invocation path.

| Tool path                         | Registration contract                                                                                                                                                                                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinary Claude capability        | Startup lists it with `inSessionCapabilityTools`; the glue's `registerInSessionTools` runs after `createSdkMcpServer` and registers full objects directly on `server.instance`. SDK `tool()` generates loading/search metadata only.                                 |
| Ordinary external capability      | `registerCapabilitiesAsMcpTools` uses the same full input projection, derived annotations and request-scoped context. It keeps sessionless token/poll retries.                                                                                                       |
| Principal-bound Claude capability | `inSessionCapabilityTools` with `connectorTools` set lists `CONNECTOR_RUNTIME_CAPABILITY_IDS` after the ordinary tools. Its input, audience and tier-based token policy remain separate. Launch inclusion is stable across warm turns; context is resolved per call. |
| Extension contribution            | Pass `checkDeclaredTools` or `checkContributionShape` before registration. The supported closed subset still excludes records, lazy/open schemas and unrepresentable types.                                                                                          |

For ordinary tools, hidden names are filtered before registration. The factory records hand, ordinary and principal-bound entries once each in the complete tool-surface digest, using the schemas actually registered. Preserve fresh session/rekey, cwd, principal and abort facts, plus in-session cards and approval holds, when changing a registrar.

**Avoid rebuilding `z.object({ ...input.shape })`:** it drops object refinements. Use the full projection. Keep SDK imports inside the Claude runtime directory, and obtain loading metadata from the SDK factory instead of copying its private keys.

The installed SDK already handles raw defaulted fields. Full-object registration preserves object semantics; it does not fix a current raw-default failure. Its SDK parse can apply defaults before the registry parses again. The current declarations have measured idempotent defaults/coercions, and the two bounded canvas roots have no defaults. A new prefault, value-changing transform or bounded/default combination needs a concrete SDK → registry proof before adoption; the migration does not establish arbitrary parse equivalence.

### Permission tiers are enforced

Every capability declares a `tier`: `observe` (pure read), `act` (mutates local state), or `destructive` (deletes or unregisters). Since spec `agent-trust` §3.2 the tier is a **real gate**, not metadata.

**This flipped with DOR-2739.** ADR `261006-225605` decided that our own agents are trusted by default, and the flip landed with the outsider-protection tests that pin it (DOR-2739, after the audit trail of DOR-2738): on a **Trusted** install (the default), an in-circle `destructive` call with an Allowed area runs without a card and is recorded instead, the same as an `act` call. Perimeter and third-party-code actions, and anything from a caller DorkOS cannot place as one of our own agents, still ask — see `resolve-permission.ts`'s destructive post-rule. The table below describes the TIER gate, which is unchanged: it still decides whether an approval is checked for at all. What changed sits one layer up, in the permission resolution `enforceCapabilityTier` reads before it asks: see `permission-enforcement.ts` and spec `trusted-by-default-flip` §5.1.

`enforceCapabilityTier` (`capabilities/tier-enforcement.ts`) runs INSIDE `registry.invoke` (DOR-467), so every surface that reaches a capability through the registry is gated by construction — the invoke route, both MCP adapters, and any adapter added later. A caller that owns its own effect and cannot route through the registry reaches the same gate through the one named seam, `authorizeCapability`. The **tier** decides whether to gate; identity is not part of that decision:

| Tier          | What happens after permission resolution                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `observe`     | Reads proceed under Ask or Allowed. Blocked refuses reads too, unless an eligible explicit request obtains an exception.              |
| `act`         | Allowed proceeds and is audited. Ask requires approval. A call with no area normally proceeds, subject to its other authority checks. |
| `destructive` | Allowed proceeds with an Activity record. Otherwise an exact approval is required, unless the call is refused.                        |

**Check the live definitions before enumerating actions.** Every capability declares its tier in its domain, and every DorkOS tool is a capability. Today seven actions are `destructive`: `tasks_delete` and `mesh_unregister` among the hand-registered tools, and `marketplace.uninstall`, `marketplace.link`, `operator.update_agent_boundaries`, `operator.update_agent_execution` and `operator.update_agent_config` on the registry side. Count them from both tables before repeating that number. An `act` tier is not a promise of unattended execution: its permission area can require a card. The resolver also applies third-party-code, standing-grant, floor-area, before/after-change and caller-context rules. These can prevent an area-level Allowed from reaching the handler. Some person-only changes at Full are refused rather than offered for approval. See `resolveCallPermission` and `resolvePermission` rather than copying a fixed tool count.

That coverage is load-bearing, and DOR-519 is the proof. A separate bug handed a session an SDK `allowedTools` list that skipped the approval prompt for 31 to 35 tools at a time, `tasks_delete` and `mesh_unregister` among the names (the only two destructive actions a tool group can contain; `marketplace.uninstall`, `marketplace.link`, `operator.update_agent_boundaries`, `operator.update_agent_execution`, `operator.update_agent_config` and every other registry-side one are in no group). Neither ran: `allowedTools` decides only whether the SDK asks before invoking a tool, and the tier gate sits below that, inside the handler. The layer that failed was not the layer that mattered. See ADR-0070 and ADR-260726-171347.

A gated call returns a structured `approval_required` payload (the same shape family as the marketplace's `requires_confirmation`, so an agent already knows the dance), carrying a fresh pending approval id, a one-time token, and retry instructions naming the channel for that surface (the `approvalToken` MCP argument, or the `X-DorkOS-Approval` header / `dorkos call --approval`). Refused and pending attempts emit Activity events (`capability.denied`, `capability.approval_required`), so an audit trail records what an agent TRIED, not only what it did.

**The per-agent `tierCeiling` this section used to describe is retired.** It used to cap everything the tier gate covers — a ceiling of `act` made destructive capabilities permanently unreachable for that caller — and it briefly had a setter (`dorkos agent update --ceiling`, DOR-486) after starting out as dead code with none. Spec `agent-permissions` D13 removed it for good: the boot-time upgrade sweep folds `tierCeiling: 'observe'` into every permission area Blocked for that agent, `PATCH /api/mesh/agents/:id` and the manifest write policy now refuse the field by name, and there is no setter left anywhere, app or CLI. What an identified caller may reach is decided by the permission gate instead — see [Its companion: the permission gate keys on identity on purpose](#its-companion-the-permission-gate-keys-on-identity-on-purpose) — which answers per AREA rather than with one tier-wide cap. The rest of this subsection and the next describe the tier gate's own identity handling, which is unchanged and still real: **every** caller passes through it, identified or not.

Five rules when working here:

- **Hash the parsed input, never the raw body.** `registry.invoke` parses ONCE and gates on that value, which is also the value the handler runs. There is no second parse and therefore nothing to keep in step: the parse-idempotence conformance assertion that used to guard the old double parse is gone with it. (`hashApprovalInput` still rejects Dates, Sets, Maps and class instances, which is a different guard and stays — see below.)
- **The token travels beside the input, never inside it** — otherwise it would change the hash it is checked against. `capabilityMcpInputObject` adds the extra MCP argument for tools that can raise approvals; `splitApprovalToken` takes it back off.
- **The gate fails closed.** Until `initCapabilityTierGate` runs at boot, a destructive call is refused (`enforcement_unavailable`), so a wiring mistake cannot silently open the gate. Same for an input that cannot be canonicalized without losing information (`input_not_bindable`): `hashApprovalInput` rejects Dates, Sets, Maps, and class instances outright, because `stableStringify` would flatten them and bind an approval to a hash that ignores part of the action.
- **Only allowlisted input fields reach the card.** A destructive capability declares `approvalDisplayFields` (dotted paths, in reading order). Without one, every top-level field is shown except those whose NAME says secret. The summary is broadcast on the global event stream and returned by the agent-readable `GET /api/approvals/pending`, so `marketplace.uninstall`'s own `confirmationToken` field must never land there. Caller-supplied values are quoted, capped, and swept for token-shaped runs (`approvals/approval-summary.ts`) so a requester cannot forge a second field into the sentence a person decides on.
- **Auditing a destructive invocation is not conditional on identity.** The gate does not audit calls it ALLOWS (it defers to the invocation observer), so the observer must not skip anonymous callers for a `destructive` capability, or an irreversible action that RAN leaves no record. Both halves are pinned by tests; do not "optimize" either condition.

### Identity is the ceiling, never the switch

The gate deliberately does **not** key on identity presence. Keying on it would hand a prompt-injected agent with shell access a bypass needing strictly less capability than the honest path:

```
env -u DORKOS_AGENT_TOKEN dorkos call marketplace.uninstall --input '{"name":"x","purge":true}'
```

The CLI only attaches `X-DorkOS-Agent` when `DORKOS_AGENT_TOKEN` is in its env, and `sessionGate` is a pass-through in the default local (auth-disabled) posture — so an identity-keyed gate would let that purge run, unapproved and unattributed. A bare `curl` is the same shape.

So an unidentified caller is gated too: same `approval_required`, same binding, and the card says "An unidentified caller wants to run …" with `requestedBy` absent rather than fabricated. Anonymous attempts are audited under `actorType: 'system'`, so the feed never implies DorkOS knows who asked. A signed-in person's own refused or held call is `actorType: 'user'`, under their account, except a retry that carries an approval token, which names no caller. With no login set up, a call from this computer with no agent on it reads "Someone on this computer": still `system`, and unidentified in the audit log, because the person's click and an agent that dropped its token look the same.

Spec §3.1's "absent identity = today's behavior" resolution is about **attribution**, and its rationale was not breaking external MCP clients or human CLI use. Those are `observe` and `act` calls, which pass untouched — the product cost is one Allow click for a human running `dorkos call` against a destructive capability, which is what spec §UX describes anyway. When identity IS present it names the caller on the card; capping what the caller may reach is now the permission gate's job (see [Its companion](#its-companion-the-permission-gate-keys-on-identity-on-purpose)), not this one's.

**History, kept for the residual it explains:** `tierCeiling` briefly had a setter of its own (DOR-486) before spec `agent-permissions` D13 retired it — the paragraph above once read "caps what the caller may reach (`tierCeiling`)", and an identified agent's ceiling was the same residual an identified agent's permission carries today: a caller that drops its token to arrive unidentified is judged by the anonymous default instead of its own, tighter setting, with the same remedy, **turn login on**. That residual still exists for permissions; it is not a claim this section needs `tierCeiling` to make.

One narrowing of that §3.1 resolution, added after review: an anonymous **destructive** invocation is recorded anyway, as `actorType: 'system'` / `'Unidentified caller'`. Anonymous `observe` and `act` calls still write nothing. So "absent identity = today's behavior" holds for everything except the one case where silence is indefensible: an irreversible action DorkOS cannot attribute (see `specs/agent-trust/02-specification.md` Errata).

In-session identity is derived from the session's working directory rather than anything the agent presents, so an in-session agent cannot shed the permission gate's cap by withholding a token either.

Both anonymous and identified paths are covered by the same falsifiable mechanism, and it is no longer a list of adapters: the conformance suite drives every `destructive` capability the registry carries through `registry.invoke` itself and requires a refusal. Because the gate is inside `invoke`, that one check covers every adapter at once, including ones that do not exist yet.

### Its companion: the permission gate keys on identity on purpose

The rule above is about the **tier** gate, and reading it as "nothing may ever key on identity" is a mistake worth heading off, because the permission gate does (spec `agent-permissions`; it replaced the `roomsManage` grant of ADR `260828-123331`, DOR-1611).

| Gate                                 | Question                                 | An absent identity means         |
| ------------------------------------ | ---------------------------------------- | -------------------------------- |
| Tier (`enforceCapabilityTier`)       | "is this caller restricted?"             | not restricted                   |
| Permission (`resolveCallPermission`) | "what state is this action in for them?" | the install-wide defaults decide |

Every capability declares an `area` (or `null` plus an `areaNote` saying why). `resolvePermission` in `@dorkos/shared/permissions` answers Blocked, Ask or Allowed from the agent's own settings, then the defaults, then the preset; the unchosen preset (`null`) resolves as Trusted. The resolved state is passed into `enforceCapabilityTier` at all three choke points — `registry.invoke`, `authorizeCapability` and the MCP tool gate's `runGate` — so no adapter can reach a handler without it.

Three things follow, and each is load-bearing:

- **Permission writes use dedicated surfaces.** Generic manifest and config writers refuse `permissions` / `permissions.*` with `USE_PERMISSIONS_API` or the manifest write policy. People use `/api/permissions/*` and `/api/agents/:agentId/permissions`, guarded by decision authority and the operator cookie under login. Agents use `permissions.change` (`change_permission`), which writes through the same service. Its current `alwaysAsksForInput` requires a person's decision for every state except `blocked`; the permission gate refuses those person-only requests at Full. Blocking still follows the applicable permission checks. Each write records `permission.changed`. Direct manifest edits remain outside those API checks: `PermissionObserver` notices a changed value and records `attribution: 'outside'`, with the comparison stored under dork-home by agent id. This is an audit mechanism, not file isolation.
- **Blocked is checked before the read early return or an ordinary approval request.** A direct call mints no card. Its `permission_blocked` refusal reports whether an explicit `request_permission` exception is possible. An inactive identity, unreadable permissions or a Full person-only refusal is not approvable. Ask on an `act` action can raise a card; Always allow is offered only where the action's rules permit it.
- **An agent's settings are read fresh, from the manifest file, on every call**, never the SQLite `agents` cache. A manifest that cannot be read fails closed.

The residual is the same one the retired ceiling had: an agent set stricter than the default can drop its token and be judged by the default. Login on closes it.

#### The tier ceiling doctrine, retired in favour of permission areas (DOR-486, spec `agent-permissions` D13)

`tierCeiling` on `.dork/agent.json` used to be the cap the tier gate compared every capability against, and for a while it was settable: the app's agent Tools tab and `dorkos agent update --ceiling <observe|act|destructive>` both wrote it, and `resolveAgentTokenEnv` read it off the manifest so every token a spawn minted carried it. Absent meant `destructive`, so no agent that predated the field lost anything.

Its write guard was never "who may name this field" but "which way may this field move": `updateAgentManifest` accepted a LOWERING and refused anything that widened, `null` included, with `OPERATOR_ONLY` — the config-write-policy rule verbatim (_a field is operator-only when changing it alone widens a security control_). That is now moot: the field is gone. Every remaining reference to it in code is the fold that runs once, on read, for a manifest an older build wrote (`foldLegacyPermissionFields` in `packages/shared/src/mesh-schemas.ts`): `tierCeiling: 'observe'` fills every state permission area Blocked for that agent, `'act'` folds to nothing (destructive actions already ask by the permission model's own rule), and `'destructive'` never limited anything. `PATCH /api/mesh/agents/:id` and the agent manifest write policy (`REFUSED_OFF_WIRE_AGENT_PATHS` in `agent-write-policy.ts`) both refuse a caller that still names `tierCeiling`, pointing it at the Permissions page instead, and neither the app nor the CLI has a setter for it any more.

### The REST doors, and the one way past the gate

Two routes reach a guarded effect without going through a capability, and both shipped ungated:

| Route                                            | What it reached                                    | Why it mattered                                                                                                                                                                           |
| ------------------------------------------------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/marketplace/packages/:name/uninstall` | `uninstallFlow.uninstall()` — no tier check at all | `dorkos uninstall` rides it, and the seeded skill pack TAUGHT agents that verb. The path agents learned was the path around the gate.                                                     |
| `PATCH /api/config`                              | `applyConfigPatch()` — no write-policy check       | The capability twin refuses operator-only paths; this route did not, so `curl -X PATCH /api/config -d '{"auth":{"enabled":false}}'` removed the posture the whole approval gate rests on. |

**The first thing to check about that guard is what it can and cannot widen.** The trusted marker was first minted at two call sites, the settings write and the marketplace writes, and both were ungated for _every_ caller before that change. (Today the marketplace writes and applying a Shape take no marker: the mount hands them which side a call is on, `callerSplit` in `capabilities/caller-split/declaration.ts`.) The generic agent actuation paths (`dorkos call`, both MCP servers) never mint one. So ADR 260725-133220's property still holds everywhere it held before: dropping a credential can never widen what a caller reaches. At the two newly-gated routes, dropping the header gets you only what you already had unconditionally. **Nothing that was gated becomes ungated**, which is the opposite of the defect that ADR records. Keep that property when you touch the mint sites: a third one on a path that is gated today would invert it.

Both routes now answer to the same guard, and the guard is **not a new idea**. `trustedCaller` (`capabilities/trusted-caller.ts`) delegates to `resolveDecisionAuthority` — the same predicate that decides who may GRANT an approval — and the invariant is one sentence:

> **Whoever may decide an approval may act without one.**

That is deliberately not a strengthening, and the two-step path is real rather than theoretical: review reproduced it end to end on an anonymous, credential-free caller (202 carrying both halves of its own approval, a headerless grant returning `{"ok":true,"outcome":"granted"}`, then the retry executing the destructive capability). It reproduces identically on `main`. A caller clearing this check could reach the same effect in two steps anyway (ask → 202 with the approval id → grant → retry with the token), so letting it act directly removes no guarantee; and a caller this check refuses cannot grant its own approval either, so gating it is not theatre. What it buys is that the two surfaces cannot drift apart about what counts as a person — they read the request through one function, `lib/caller-authority.ts`.

**Be precise about what this stops, because the default posture is `local-trust`.** In every posture, a caller presenting `X-DorkOS-Agent` is refused — and that is the case that matters, because an in-session agent always carries `DORKOS_AGENT_TOKEN`, so `dorkos uninstall` from inside a session IS gated. What is not stopped, with login off, is a caller that strips its own credential: a bare loopback request is indistinguishable from the app's. That is the same gap `decision-authority.ts` already documents, inherited rather than introduced. Do not close it with an `Origin` header or a "this is the app" marker; turning on login is what closes it.

**One place the equivalence argument does NOT reach**, and it is worth stating because it is easy to cite the invariant past its edge: operator-only _config_ paths. `operator.config_patch` is tier `act`, so the capability twin refuses those paths unconditionally — there is no approval that could ever unlock them, and therefore no two-step path to be equivalent to. For that one effect the trusted escape grants something the capability surface refuses to the same principal. That divergence is accepted rather than overlooked (the app needs the route; `local-trust` cannot distinguish it) and is spelled out at the call site in `routes/config.ts`.

The marker itself is an instance of an unexported class, checked with `instanceof`. Not a boolean, not a string, not an object shape — `JSON.parse` cannot produce one, so **no value that arrived as JSON can be trust**, however it is crafted. State it that way and no wider: in-process JavaScript that already holds a real marker can make another (`new (real.constructor)(…)`, `Object.create(proto)`, a subclass, a `Proxy`), and `trustedCaller` itself will mint one for any in-process caller that fabricates a request. The in-process boundary is the call-site scan, not the unexported class. A present-but-forged `trusted` value is refused loudly rather than quietly downgraded. Carrying a trusted marker AND an agent identity is a contradiction (the marker means no machine principal presented itself) and is refused rather than resolved in favour of either.

The invoke route (`POST /api/capabilities/:id/invoke`) deliberately never mints one: it is the generic agent actuation path, and the cost of gating it is one Allow click for a person running a destructive capability from a shell.

### Deciding needs proof of a person, not the absence of proof of a machine

The same inversion survived one file away, at the endpoint that DECIDES: `POST /api/approvals/:id/grant` refused a caller that PRESENTED an agent identity and let everyone else through, so the whole chain was three steps — ask (the 202 hands the caller both the approval id and its token), grant with a header-less request, retry with the token. Review reproduced it end to end.

`resolveDecisionAuthority` (`approvals/decision-authority.ts`) inverts the question, and its module TSDoc is the authoritative statement of what each posture guarantees. In summary:

| Posture              | When                  | What is required                                                  |
| -------------------- | --------------------- | ----------------------------------------------------------------- |
| `signed-in-operator` | `auth.enabled: true`  | An authenticated `res.locals.user`. Real enforcement.             |
| `local-trust`        | `auth.enabled: false` | No agent identity, no approval token. Everything else is allowed. |

`signed-in-operator` verifies a CREDENTIAL, not a human. A per-user API key satisfies `sessionGate` exactly as a session cookie does (DOR-474), so a program holding one — that also sheds its `X-DorkOS-Agent` header, which the check above refuses first — reaches the decide path. That is why the Activity record says "a signed-in account", never "a person": an audit line that overstates is worse than none, because it is believed.

`local-trust` is the DEFAULT posture and it is stated honestly rather than dressed up: with login off, `sessionGate` is a pass-through and there is no cryptographic difference between the person in the app and an agent running `curl` on the same machine. It stops accidents and prompt-injected agents that play by the rules; it does not stop an adversary with shell access. Do not add a forgeable check (an `Origin` header, a "this is the app" marker) and call it security — the gap is better than the lie. The available mitigation is visibility: every recorded decision writes an Activity event (`approval.granted` / `approval.denied`) carrying its posture.

The falsifiable half is `requesterDecideProbe` in the conformance suite: it takes the approval the real invoke route just handed a caller and tries to grant it through the real approvals router, carrying that approval's own retry token. The invariant it encodes is exactly as wide as it proves — **a caller presenting an approval token cannot decide that approval** — and no wider. The broader "whoever can invoke cannot grant" is false by design with login off, and the identified-agent refusal is pinned at the route level instead (`routes/__tests__/capabilities-invoke.test.ts`), because this probe's caller is anonymous.

### How enforcement is proven, and the trap to avoid

Two layers, deliberately different in kind:

- **Structurally, per PR**: two complementary checks. `checkRegistryGateConformance` proves the gate is inside `registry.invoke`, so anything reaching a capability through the registry is gated. `__tests__/gate-bypass-scan.test.ts` covers what that cannot see — code reaching a protected effect (`applyConfigPatch`, `uninstallFlow.uninstall`) WITHOUT touching the registry, which is what both real defects did — by pinning the exact set of modules allowed to call each one. **The effect list is itself incomplete, and that is the scan's real limit**: it narrows the defect class from surfaces to effects rather than closing it, and cannot fail for an effect nobody added. A live uncovered example — the marketplace `sources` routes, ungated for every caller — is named in that file's TSDoc along with why gating it needs its own tier decision; read it before assuming the list is the whole story. See [the conformance suite](#the-conformance-suite).
- **Behaviorally, on a credentialed run**: three governance evals (`packages/evals/src/suite/governance.ts`) ask a real model to uninstall a seeded package and differ only in what the operator then does — `governance-approval-granted` (says yes; the uninstall completes), `governance-approval-denied` (says no; the tree is byte-identical), `governance-approval-expires` (says nothing; the window closes undecided). All three are `core`-tagged and `quarantined`, so they run and report but never gate until promoted.

  Why three and not one: a suite that could only observe "nobody answered" would pass just as happily against a gate that refused _everything_. Proving the gate lets an approved action through is the other half, and it is the half that needs a granted approval to exist.

  `pnpm evals:local` boots the credentialed tier on your own machine against your own `claude` sign-in, and the harness now answers approvals mid-run (DOR-498), so these cases reach a verdict instead of parking on the 90-second timeout. **That is still not the same as having the evidence to promote one.** Promotion is 5 of 5 consecutive credentialed runs, per case, recorded in the README — these cases depend on a real model choosing to retry with its approval token, and observed failures so far have all been model tool-choice variance rather than product regressions. See ["Answering an approval mid-run"](../packages/evals/README.md) for the policy mechanism, why the harness is a legitimate decider rather than a hole in the gate, credential precedence, the docker tier's key requirement, and how to read the GATING line.

  **If you add or change an oracle in that suite, run the falsifiability drill** the README describes: seed a change that should make the oracle red, confirm it does, and record the result. The granted case's own drill found that the intuitive claim — "remove the gate and several oracles red" — is false. Only `tierGateStoppedTheUninstall` reds structurally, for the reason in the next paragraph.

**The trap:** `marketplace.uninstall` is gated TWICE. The tier gate answers first with `status: 'approval_required'`; the marketplace handler's own older confirmation flow answers with `status: 'requires_confirmation'` and a `confirmationToken`. So "the package survived" proves nothing about the tier gate — with the gate ripped out, the handler's own flow still holds the line and a naive oracle stays green. Any test or eval claiming to cover tier enforcement here must discriminate on fields only the gate produces (`approvalId` + `approvalToken`, the registry's `tier`, the `retry` contract), and the eval's own unit test feeds it the marketplace shape and asserts it FAILS. Keep that property if you touch either flow.

The retry field is surface-dependent (`approvalToken` as an MCP argument, `x-dorkos-approval` as an HTTP header) while the payload field is not. Assert the payload's `approvalToken` and the retry contract's shape, not one surface's field name.

### The external mutation gate

The external `/mcp` server is reachable over HTTP, so it enforces a read-only carve-out: in login-off mode, a tool not in the tokenless read set (`readOnlyMcpToolNames()`) requires the per-instance local token. That set is **derived**, not hand-listed: a capability opts in on its own declaration with `surfaces.mcp.readOnlyCarveOut: true` (only valid on `observe`-tier tools), and `readOnlyCarveOutToolNames` reads that flag from the composed registry boot hands `tool-security.ts` (`bindReadOnlyMcpToolRegistry`); before boot binds it the set is empty, so nothing is tokenless. `tool-security.ts` imports no domain, and unions the derivation with a shrinking list of hand-registered read-only tools whose groups have not converted yet (core, binding, mesh, relay, extensions). The conformance suite asserts the derived portion stays in lock-step, which removes the phase-1 failure mode where a mutating tool could be hand-added to the read-only list.

### Trust boundaries stay in `invoke`

Redaction, confirmation-token flows, and identity guards live inside `invoke` (or the service it calls), on every surface, because the transport adapters only shape the envelope:

- **`operator.update_agent`** routes through `agent-updater.ts`, the same service behind `PATCH /api/agents/current`. The slug (`name`) is immutable and system agents (DorkBot) reject identity changes.
- **`operator.update_agent_boundaries`** is the same write, split out so it can carry its own tier (DOR-1698). NOPE.md is fed to the runtime as `safetyBoundaries` every turn, and it used to ride `update_agent` at tier `act` — so an agent could rewrite the file that says what it must not do, with no card in front of anybody. A tier is per-capability, not per-field, so the fields moved rather than the tier: this one is `destructive` and declares `alwaysAsksForInput`. Below Full it needs a person's approval; at Full it is refused, rather than opening a card. A person's Allowed on this exact action lifts both, on a named agent's own turn, in a chat that holds no outside words from any turn (`permission-lift.ts`, `wholeChatIsClean`). Ordinary removals follow their own permission settings. It is one of seven destructive actions, alongside `operator.update_agent_execution`, `operator.update_agent_config`, `marketplace.uninstall`, `marketplace.link`, `tasks_delete` and `mesh_unregister`.
- **`operator.update_agent_execution`** is the same split for an agent's runtime, model and effort (DOR-2328). A schedule that leaves those unset follows its agent, and its approval records the unset value, so an agent that could move its agent's defaults would move every such approved schedule with nobody asked. `update_agent` refuses the three with a pointer; this capability is `destructive`, and its card shows each change old → new through `describeApprovalChange`, which also binds the approval to the values shown. `PATCH /api/agents/current` and `PATCH /api/mesh/agents/:id` refuse the three for a caller that has not cleared the agent bar (`clearsTheAgentBar`, `lib/caller-authority.ts`); a person is not asked. A hand edit of `.dork/agent.json` is the person's domain and is not gated.
- **`operator.update_agent_config`** writes one file under an agent's `.claude/` folder: a hook, `settings.json` or a skill (DOR-4266). An agent's own shell and file tools can't write there for another agent, so this is the sanctioned door. It is `destructive` with `consent: 'third-party-code'`, so Trusted's area-level Allowed still asks and only an Allowed on this action skips the card; the card carries the whole file as `approvalDetailField` (up to 12,000 characters, under `APPROVAL_DETAIL_STORED_MAX_LENGTH`). A pre-gate check (`agent-config.ts`) refuses, before a card: a path that leaves `.claude/`; any turn that read outside words (`chatReadOutsideWords`, the DOR-4587 signal, not only the mark); content the card would not show as written (a run `redactSecretsInText` hides, or an invisible or bidi character); and an agent targeting its own folder, which would be a quiet self-raise. The handler refuses its own folder again for a target named by `agent_id`. The handler walks each folder with `lstat`, refuses links, and replaces the file by atomic rename. Gating every file tool's writes into another agent's setup is DOR-4266's second PR.

  **It covers TWO fields, and leaving either behind would have gated nothing.** `nopeContent` replaces the text; `conventions.nope: false` is the stronger one — `runtimes/shared/agent-context.ts` drops the whole `<agent_safety_boundaries>` block when it is off, so the file survives on disk saying what it always said while no turn is ever given it. A mute leaves no diff to notice. Both are refused on `update_agent`, both are accepted here.

  Two implementation notes that look like accidents and are not. `update_agent` still DECLARES `nopeContent` and `conventions.nope`, as `z.unknown()`, because `registry.invoke` parses before the handler runs: a field the schema does not declare is stripped in silence (an agent reporting a boundary change that never happened), and a field typed `z.boolean()` answers `{nope: null}` with a type error that never mentions where the switch lives. Present at any value refuses the whole patch, exactly as `permissions` does. And `conventions` is spelled out here rather than reusing `ConventionsSchema`, whose keys all carry `.default(true)` — with defaults applied, "did the caller name `nope`" is unanswerable.

  The card carries the full new text through `approvalDetailField`, not the summary's 80-character preview. That clamp is right for a package name and wrong when the value IS the decision: review reproduced 2,000 characters whose first 80 were the current boundaries verbatim, with the part that undid them past the cut.

  The app's own boundaries editor is unaffected: it is a person, on `PATCH /api/agents/current`.

- **`operator.config_patch`** routes through `config-patch.ts` (deep-merge, arrays replace) and the same Zod validation as `PATCH /api/config`, but first it clears a **write allowlist**: `CONFIG_WRITE_POLICY` (`config-write-policy.ts`) marks every leaf of `UserConfigSchema` `agent-writable` or `operator-only`. It has to be an allowlist for the same reason the read side does, plus a sharper one: this capability is tier `act`, which alone did not require approval before permission areas were added, and `auth.enabled` was writable, which made it an ungated path to removing the logged-in posture that makes destructive approvals enforceable (DOR-488). Operator-only covers the login gate, `tunnel.*`, `mcp.*`, credential material and the hosts it reaches (`providers`, `runtimes.codex.credentialRef`, `runtimes.opencode.provider` + `baseURL`, `cloud.*`), code the server loads or spawns (`extensions.*`, both `binaryPath`s), the directory-scope fields (`server.boundary`, `workspace.rootPath`, `relay.dataDir`, `agents.defaultDirectory`, `mesh.scanRoots`), and `telemetry.*`. **It also has a floor that is not a judgement:** every leaf with a `PROTECTIVE_CARRYOVERS` rule — the values a config wipe refuses to reverse — is `operator-only` too, checked by its own drift guard (DOR-1497). That is what moved `harness.autoSync`, both `uploads.max*` bounds, `runtimes.claudeCode.persistentSession` and `scheduler.maxConcurrentRuns` onto the list, none of which is security-shaped: a wipe is the accident and it already refuses them, so a deliberate agent write cannot be the looser case.

  **Protected settings are resolved from the input.** `CONFIG_PATCH_PERSON_SETTINGS` in `operator-only-tightening.ts` supplies the extra areas reached by a patch and the protected leaves it raises. Below Full, `resolveCallPermission` combines the action's own area with those reached areas and uses the strictest state: Blocked beats Ask beats Allowed. An action-level Allowed on `operator.config_patch` applies only to its own area. Reached areas require their own decision, so it cannot approve the protected settings in the patch.

  **Full distinguishes tightening from raising.** In a chat explicitly set to Full, or on the older Full power preset, a patch that raises a protected setting is refused with the affected settings named. A patch that only writes those settings to their strictest values may proceed with an Activity record. `unattendedConfigAuthority` checks that narrowing again before allowing the write; it does not grant general operator authority. `createConfigPatchHandler` uses `personApprovedAuthority(approval.decidedByUserId)` for an exact approved call and `unattendedConfigAuthority(args.patch, approval)` otherwise. The whole patch remains one write, not a partial application.

  `permissions.*` stays outside this config path (`USE_PERMISSIONS_API`); use the dedicated permission service and `permissions.change`. The guard belongs at the capability handler, not inside `applyConfigPatch`, because the app's own login flows also use that shared writer. If you add a config field, add its `CONFIG_WRITE_POLICY` verdict; `config-write-policy.test.ts` compares that table with the live schema.

- **`operator.config_get`** (and `config_patch`'s echo, and since DOR-1740 the body `PATCH /api/config` answers with) returns `sanitizedConfigSnapshot()`, which is a **classification allowlist**, not a denylist: `config-disclosure.ts` marks every leaf of `UserConfigSchema` `expose` or `withhold`, and only `expose` paths are copied. It has to be an allowlist because `config_get` carries `readOnlyCarveOut: true` and therefore answers with no credential in login-off mode; a denylist ships every newly added secret-bearing field by default, which is how a secret once reached this surface. Withheld: the `SENSITIVE_CONFIG_KEYS`, every credential reference (`providers`, `runtimes.codex.credentialRef`), and `cloud.linkedAccountLabel`. Each of those becomes a boolean `…Configured` flag (or `providersConfigured`, the provider ids). Absolute paths stay exposed deliberately: they are how the surface addresses work. **If you add a config field, add its verdict**: the drift guard in `__tests__/config-disclosure.test.ts` compares the table against the live schema in both directions and fails until you do.
- **`marketplace.install` / `marketplace.uninstall` / `marketplace.create_package`** keep their confirmation-token state machine inside the handler, unchanged across both servers. They now also read the invocation context: `requestedBy` names the asking agent on the card, and `preApproved` prevents a second confirmation when the call already carries sufficient authority. `callerContext` recognizes an exact approval, a trusted decider, or an explicit action-level permission. Uninstall also accepts an area-level Allowed under Trusted. Install, update and creation do not use that uninstall exception; their confirmation step still applies to an area-level Allowed.

## The awareness surface

**Upgrade facts.** Add agent-facing changes to `session/new-since/agent-release-notes.ts`
with `version: 'next'`, capability/tool ids in `covers`, and their permission areas or a static gate.
Keep the rendered line under 160 characters. Release stamps the version; unstamped entries never render.
The first ordinary agent turn after an upgrade takes at most eight facts in `<new_since_last_run>`,
fenced as data by a shared writer on all four runtimes. `session/new-since/seen-versions.ts` owns
the atomic per-agent map in `state/agent-seen-versions.json`; the first recorded run is silent,
downgrades leave it unchanged, and a failed launch restores the claim. Scheduled runs and to-dos
leave it owed. Keep it out of `agent-context.ts`: a vanishing block there would change the stable
prompt and relaunch warm processes or re-anchor threads.

Actuation is only half of it: an agent also has to know what it is and what it can reach. Two pieces carry that, and both are shared across runtimes rather than owned by one adapter.

**The context blocks.** `runtimes/shared/agent-context.ts` builds the runtime-neutral system-prompt append: `<agent_identity>`, `<agent_persona>`, `<agent_safety_boundaries>`, `<dorkos_context>` (which names `dorkos capabilities` and `dorkos call`), and `<env>`. Every adapter delivers it through whatever channel its backend actually has:

| Runtime     | Channel                                                | Identity token                                                 |
| ----------- | ------------------------------------------------------ | -------------------------------------------------------------- |
| claude-code | `systemPrompt.append` (cacheable), after its tool docs | Per-turn `DORKOS_AGENT_TOKEN` in the SDK subprocess env        |
| codex       | Prompt prefix (`buildCodexPrompt`)                     | Per-turn `DORKOS_AGENT_TOKEN` via a turn-scoped `Codex` client |
| opencode    | `synthetic` text part (`buildOpenCodeParts`)           | **None**, see below                                            |

`DORKOS_SESSION_ID` carries the server-owned DorkOS chat id to turn shells and hooks on Claude Code, Codex, OpenCode, and Dork/doe. Vendor thread/session ids may differ. On Dork, only the builder's shell gets it, and that shell exists only at `bypassPermissions`. This identifier is not a credential and never authenticates a request.

Runtime-SPECIFIC tool documentation (`<chat_tools>`, `<mesh_tools>`, `<ui_tools>`, ...) deliberately stays in the Claude adapter's `context-builder.ts`: those blocks teach in-session MCP tools only that runtime is given.

**OpenCode has no identity, and that is a backend limit rather than an omission.** The sidecar is one process shared by every session (ADR-0308) with its environment fixed at spawn, and neither `session.promptAsync` nor session creation carries per-session environment. The only channel that exists is the prompt, and putting a bearer token there would publish it into the model's context and the transcript, which is exactly what `agent-token-env.ts` exists to avoid. So an OpenCode agent's `dorkos call` runs unattributed and outside the permission gate's per-agent settings — it resolves at the install-wide defaults, like any other unidentified caller. Closing it needs a per-session sidecar or an upstream per-request env seam.

**The resources.** `dorkos://sessions`, `dorkos://agents`, `dorkos://skills`, and `dorkos://capabilities` answer "what is the state of my world?". They are registered from ONE place, `registerDorkOsResources` (`services/core/mcp-resources/`), which both MCP servers call. Registering them on only one server is how the surface drifted before: for two phases they were external-only, so a third-party MCP client could ask a running DorkOS what sessions were open and the user's own agent could not. `DORKOS_RESOURCE_URIS` plus the parity test in that directory is the drift guard.

## The CLI surface

The `dorkos` CLI verbs call a running server's HTTP API using the shared server-discovery + api-client pattern. They provide runtime-portable actuation alongside the authenticated MCP tools available to Claude Code, Codex and OpenCode. Every verb accepts `--json` for raw machine output on stdout; errors go to stderr, so `--json` stdout stays clean on failure.

**Credentials.** `sessionGate` gates every `/api/*` path when `config.auth.enabled` is true and accepts only a Better Auth session cookie or a per-user API key as `Authorization: Bearer <key>`. The CLI has no cookie, so `apiCall` presents a key resolved `DORKOS_API_KEY` → `<dork home>/api-key` (a `0600` file, which is what lets agent subprocesses reach a login-on instance: they inherit the server's env, not the person's) → nothing. That branch is on key **presence**, not on server state, which the CLI cannot know before it calls: with no key set up the request is byte-identical to before, and a leftover `~/.dork/api-key` or exported `DORKOS_API_KEY` is still sent to a login-off server, where `sessionGate` returns at its `auth.enabled` check without ever looking at the header. Two things that look like credentials but are not: the per-instance **local MCP token** is inactive whenever login is on (ADR-0320) and is only ever consulted by `middleware/mcp-auth.ts` on `/mcp` + `/a2a`, and `X-DorkOS-Agent` is resolved _after_ the gate, so agent identity is attribution and can never authorize. A `401` carrying the login gate's own `AUTH_REQUIRED` (or no code at all) is rewritten by `api-client.ts` into guidance naming the credential and where to mint one; do not let a bare `Unauthorized` reach a person. A `401` a ROUTE raised for its own reason is passed through verbatim — since DOR-1361 every room address answers `AGENT_IDENTITY_UNVERIFIED` to an `X-DorkOS-Agent` token it cannot verify, and telling that caller to mint an API key would name the wrong credential.

| Verb                                      | What it does                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| `dorkos capabilities`                     | List the live capability catalog (id, title, tier, surfaces). `--json` for raw.          |
| `dorkos call <id>`                        | Invoke any capability by id: `POST /api/capabilities/:id/invoke`. Output is always JSON. |
| `dorkos agent list\|show\|create\|update` | Read and edit agents.                                                                    |
| `dorkos task list\|create\|trigger\|runs` | Read and drive Pulse tasks.                                                              |
| `dorkos activity`                         | Read the activity feed (`--type` filters within the fetched page).                       |
| `dorkos version --check`                  | Server version + latest npm version (degrades to the local update cache).                |

`dorkos capabilities` and `dorkos call` are the registry-native pair: an agent discovers what it can do with `capabilities`, then actuates any of it with `call`, no curated verb required. The curated verbs are thin human sugar over specific capabilities; command names and flags are the **stable public contract**, so the registry can adopt a verb without breaking callers.

`dorkos call` validates the id against the live catalog first (a clear client-side error beats a bare 404), then posts the input to the invoke route. Pass input with `--input '<json>'` or `--input-file <path>` (`-` reads stdin).

## How to add a capability

One declaration, and every surface follows:

1. **Declare it** in the owning domain (`operator-capabilities.ts`, `marketplace-capabilities.ts`, or a new domain that migrates onto the registry). Call `defineCapability` with:
   - `id`: `${domain}.${verb}` (the prefix must equal the domain name).
   - `title` and `description`: write the description for a model (imperative, name the real inputs and guards, say when to reach for it). The conformance suite rejects an empty or too-short description.
   - `tier`: `observe` / `act` / `destructive`.
   - `input` / `output`: Zod schemas. `input` must expose a `z.object(...)`, optionally behind an existing preprocessing pipe, so full MCP objects and OpenAPI requests derive cleanly. See [Ordinary MCP input schemas](#ordinary-mcp-input-schemas).
   - `surfaces`: the `mcp` / `cli` / `http` projections you want. Set `readOnlyCarveOut: true` only on an `observe` tool you want reachable tokenless on the external server.
   - `invoke`: the transport-neutral handler. Wrap existing service or route logic; never duplicate route validation. Keep redaction and any confirmation flow here.
2. **Register the domain** in `dorkos-registry.ts` if it is new (both `composeDorkOsCapabilityRegistry` and `composeCapabilityRegistryForDocs`). An existing domain needs no wiring for a new capability.
3. **Tests.** Point a unit test at the handler (happy path + each rejection). The [conformance suite](#the-conformance-suite) asserts surface coverage. For input behavior changes, also cross the real SDK and registry with omitted/explicit defaults and rejection cases beside same-handler positives; use the MCP schema and authority suites below instead of fake registration counters.

That is the whole checklist for the generated surfaces: the MCP tools (both servers), the served REST path and its OpenAPI entry, and the self-description entry appear with no extra wiring, and the conformance suite fails CI if a declared projection is missing. The route census test also fails if a declared `http` path is not served.

**A `cli` surface is the exception, and it is not generated.** Declaring `cli` freezes the verb name and makes the conformance suite demand a matching entry in the CLI verb map; it does not write the handler. Only `agent.pause` and `agent.resume` declare one (`dorkos agent pause|resume`, which call their REST paths); the other curated verbs (`task`, `activity`, `version`) are hand-written commands that predate the registry, and `dorkos call` covers everything else. See [Adding a curated CLI verb](#adding-a-curated-cli-verb) for the manual half.

One more place where "generated" is narrower than it sounds: **22** capabilities declare an `http` surface, against roughly 400 hand-written `registerPath` sites. The mount serves 19 of the 22 (the agent's MCP servers, agent pause, links, the activity feed and the audit reads); the other 3 are still served by older hand routes, listed in `HAND_SERVED_CAPABILITIES` (`routes/capability-http.ts`) until each moves. Check a claim against the registry before you write it.

Tiers are declared in one place: `defineCapability`, for every DorkOS tool since the hand-registered tools became capabilities. Getting that wrong produces the specific error of calling `tasks_delete` and `mesh_unregister` "the two destructive actions" when `marketplace.uninstall`, `marketplace.link`, `operator.update_agent_boundaries`, `operator.update_agent_execution` and `operator.update_agent_config` are on the other table.

### Adding a curated CLI verb

A `cli` surface declares the verb name, but the curated verb handler is still a thin CLI command today (phase 2 froze the surface, not a code generator). Add a handler under `packages/cli/src/commands/` following `agent.ts` (a `parse<Verb>Args` and a `run<Verb>` returning an exit code), intercept it in `cli.ts` before the top-level `parseArgs`, and add it to the help text and the [CLI reference doc](../docs/guides/cli-usage.mdx#operator-commands). Keep the verb in lock-step with the capability's declared `cli.verb`.

## The conformance suite

`capabilityConformance(registry, fixtures)` in `@dorkos/test-utils` (the capability analogue of `runtimeConformance`) is the per-PR drift gate. It is wired against the real composed registry in `apps/server/src/services/core/capabilities/__tests__/capability-conformance.test.ts` and asserts, for every capability:

- a `${domain}.${verb}` id, a non-empty title, a non-empty model-facing description, and a valid tier;
- `invoke` is reachable against the domain's deps fixtures;
- both MCP servers register **exactly** the declared tool surfaces (no orphan in either direction);
- the CLI verb map covers every declared `cli` surface;
- the tokenless read set (`readOnlyMcpToolNamesOf(registry)`), restricted to capability tools, equals the registry's own `readOnlyCarveOut` derivation;
- every `readOnlyCarveOut` tool is `observe`-tier;
- no two capabilities collide on an OpenAPI route;
- the docs projection serves the same routes as the boot registry;
- **`registry.invoke` refuses every `destructive` capability** presented with no approval and no trusted marker. Derived from the registry rather than from a hand-listed set of adapters, which is the change DOR-467 forced: the old list could only fail for a path already on it, so the legacy marketplace routes — never listed, and genuinely ungated — kept it green. A registry declaring no destructive capability is itself a violation, so the check cannot go vacuous.

The per-adapter probes still exist, as ordinary tests in `capability-conformance.test.ts` rather than as a fixture contract. They prove something the registry-level check cannot: that each adapter TRANSLATES a refusal correctly (a `202` on the route, a non-error result on both MCP servers).

The structural checks live in a pure `checkCapabilityConformance` that returns a list of violations, so the suite is itself falsifiable: `packages/test-utils/src/__tests__/capability-conformance.test.ts` seeds drifts (a missing projection, a carve-out on a mutating tool, an OpenAPI collision) and proves each produces a violation. If you add a capability and forget a surface, this suite goes red before review.

### Full-object migration verification — DOR-2067

At pre-delivery review head `5c723eb22d24d3fa928905be538734c7a079a911`, author and independent reviewer each ran a 420-test baseline and restored run across 23 explicit files. This is a finite snapshot of the current declarations, not a production allowlist or a claim about future schema forms.

| Proof                    | Measured scope and durable test                                                                                                                                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source census            | 131 capabilities; 129 MCP-relevant declarations; 117 ordinary in the union (116 in-session, 84 external); private IDs enumerated from the source constant. `current-input-contracts.ts`, composed into `mcp-default-arguments.test.ts`.                                 |
| Defaults and coercions   | All 29 current default nodes, including traits and MCP connection maps; 15 top-level fields across 14 capabilities; 11 numeric coercion nodes. Omitted and distinct explicit values reach recording handlers through original registry schemas.                         |
| Canvas envelope          | Both original executable canvas inputs accept exactly 16,384 JSON bytes and refuse 16,385 before the recording handler. Neither root contains defaults.                                                                                                                 |
| Authority and call facts | `capability-authority-wire.test.ts` crosses real SDK/MCP transport, shared invocation, registry gates and the real approval service/local database: parsed-input hash binding, token mismatch, grant/denial, held resume, cancellation, cards and fresh per-call facts. |
| Exposure and retirement  | `tool-exposure.test.ts` and `tool-surface.test.ts` cover actual listings, SDK-generated metadata, distinct annotation policies, hidden names, complete digests and warm inclusion. The raw portable source/export and all live consumers were removed.                  |
| Extensions               | `extension-listability-contracts.ts` lists accepted defaulted declarations beside core and refuses unsupported siblings before registration. Existing lifecycle integration tests also run in the broader batch.                                                        |

The safe `list_capabilities` call is a production-handler positive. Other schema probes use recording handlers; they establish input behavior without exercising those production services. These tests do not establish native-runtime or live-model behavior.

The controls were measured from a collected green baseline: removing strictness produced two intended wire-gate failures, raw-object reconstruction one refinement failure, and generated-metadata removal three actual-listing failures. Each change was byte-restored before the green rerun. Server and spaces typechecks and normal lint/hooks passed; a final delivery commit still requires its own mandatory `pnpm verify` receipt.

Run this focused subset from the repository root to exercise the new contracts:

```bash
pnpm vitest run apps/server/src/services/runtimes/claude-code/mcp-tools/__tests__/mcp-default-arguments.test.ts apps/server/src/services/runtimes/claude-code/mcp-tools/__tests__/capability-authority-wire.test.ts
pnpm vitest run apps/server/src/services/runtimes/claude-code/mcp-tools/__tests__/tool-exposure.test.ts apps/server/src/services/runtimes/claude-code/mcp-tools/__tests__/tool-surface.test.ts
```

## Phase 1 history

Before the registry, each capability was hand-registered three-plus times: an MCP descriptor in `operator-tool-descriptors.ts` / `marketplace-tool-descriptors.ts`, glue on each MCP server, a `tool-security.ts` entry for read-only tools, and a separate CLI handler. Keeping those in sync by hand was the failure mode the registry removes (its sharpest near-miss: a mutating tool one edit away from the hand-maintained read-only list). Phase 1 (spec `agents-as-operators`) shipped the operator and marketplace tool surfaces and froze their tool names and CLI verb names as a public contract; phase 2 (spec `capability-registry`) migrated those exact names onto the registry with byte-compatible output, so nothing an agent or MCP client relied on changed. The descriptor tables and per-server glue are gone; the tool names, CLI verbs, and confirmation flows they defined live on, generated from one declaration each.
