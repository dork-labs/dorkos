---
id: 261125-114705
title: Capability HTTP surfaces carry an audience, a network mode and request facts; a reasoned allowlist holds the routes that stay by hand
status: accepted
created: 2026-11-25
spec: null
superseded-by: null
amends: [261123-170830]
---

# 261125-114705. Capability HTTP surfaces carry an audience, a network mode and request facts; a reasoned allowlist holds the routes that stay by hand

## Status

Accepted (API lead, DOR-4978, 2026-11-25; the network modes decided by Security on DOR-4978 the same day).

**Amends** [261123-170830](261123-170830-http-api-is-a-projection-of-capabilities.md), which stays Accepted. It said a capability's `http` surface grows to carry audience and that a few hand routes stay on one allowlist. This record fixes what those mean, now that routes are moving onto the mount.

## Context

Moving a hand route onto the capability mount also makes it something every agent can call, through `POST /api/capabilities/{id}/invoke`, `dorkos call` and any MCP surface. The first moves showed what that costs when nothing stops it: an agent could mark its own edits reviewed with no approval and no audit record, read the titles of a person's private chats from a workspace list, or reach a person-only action through `permissions.request_access`. Hand routes had guarded these with their own checks, each written differently. Several routes also need facts about the request (is this the owner, in person, at this computer) that a capability's input does not carry, and some are reachable from the network on purpose.

## Decision

1. **Audience.** An HTTP surface may declare `audience: 'person'`. The one gate, inside `registry.invoke`, refuses such a capability with `person_only` unless the call carries a person proof, so every path is covered, including `request_access`. Only the HTTP dispatcher mints the proof, from the same caller check the person-only hand routes used: no agent header, no approval token, no API key and no `Authorization` header, and a person session when login is on. A person-only capability declares no MCP surface. The catalog shows the audience. A capability's own REST path (never `/invoke`) mints that proof for every `observe` call, and with it, and with no API key either, the read skips only an area Blocked for agents by the area's default or the preset (never an action-level setting or a floor), recorded in the audit log as a `rest-proof` read (DOR-4978).
2. **Request facts, never headers.** A handler that needs to know about the request reads `context.request`: a few yes/no answers the dispatcher works out (clears the account owner bar, proves the owner in person, at this computer with no program key), computed only when read. Never a header, a cookie or a key. Absent on MCP, in-session and in-process calls, where every answer counts as no.
3. **Network modes.** One field, `wifi`, with two meanings kept apart. `wifi: 'lowers-power'` (which replaced `allowFromWifi`) means the action lowers an agent's power (today, only `agent.pause`). An action a person may take from another device on purpose declares `wifi: 'person-held'`, and the mount, not the handler, enforces the existing network hold for it. A test pins the exact set of surfaces with any network mode, so adding one is a reviewed change.
4. **Confirm-first.** An action that needs the person to confirm it's them uses a capability-level confirm-first hold bound to the person's session and device, single-use and short-lived, that no agent path can satisfy.
5. **The allowlist.** `apps/server/src/http/hand-routes/allowlist.ts` holds the routes that stay by hand, each with a category and a one-line reason: streams, byte uploads and downloads, OAuth and webhook callbacks, sign-in handshakes that set cookies, HTML pages, health and docs, and the invoke route. A census test keeps every `/api` route classified as a capability, allowlisted or pending; the pending list may only shrink, and the API lint's `hand-registered-path` rule turns blocking when it is empty.
6. **Every move is checked for what agents gain.** Each route that moves gets a deliberate tier and permission area, an audience, a per-reader filter on private data, and a read class for its output (`outside` for text from outside sources), plus a line in the agents' awareness block. A fresh review checks agent exposure before the pull request opens.

## Amendments (2026-11-26, as A1 built them)

Each was decided with Security (t1j) on DOR-4978 and is enforced by code and a pinned test.

1. **Network modes, built.** The capability field is `wifi?: 'lowers-power' | 'person-held'` (it replaced `allowFromWifi`). A narrow list names each id with its one mode, and a census pins the set. A held, unproven Wi-Fi device may not give an agent work: it can't make or hand over an agent's to-do, change or answer an agent's promise, or replay queued canvas work.
2. **Writes that are network-reachable by design** stay hand routes until A5 decides whether a person-held audience may accept an API key. They sit on the allowlist in the category `network-reachable`, each linked to DOR-5267, and a census pins all of them. When `PATCH /api/agents/:id/permissions` moves, it maps to `lowers-power` for the lowering half only.
3. **Confirm-first has a declared bar:** `confirmFirst: { bar: 'account-owner' | 'front-door' }`. The bar is static and listed per id. For `front-door`, the asking and the confirming request each pass the front-door bar, and the confirm must come in the same way (ingress kind) as the hold. The sheet and the 428 carry names and constants only. Hold and confirm are audited with the id and bar, never the input. State read for the sheet reaches the handler only as an HMAC under a per-process key, and a change answers 412. A hold raised mid-write stays a hand route.
4. **A person's reads pass an area Blocked for agents.** This applies on a capability's own REST path only (never `/invoke`), to `observe` calls only, and skips the area permission only. These reads are audited as the person, grouped per person, device and capability every 10 minutes. The grouping key never reaches a handler.
5. **Request facts stay yes/no answers.** A handler sees only the pinned list of answers (owner, person, at this computer, held Wi-Fi owner, agent bar, front-door owner and elsewhere, and so on). An id, address, token or key never reaches it.
6. **One import port.** A capability imports `defineCapability`, its types and `CapabilityToolError` from `services/core/capabilities/capability-definition.ts` only. The composition root `core/self-description/dorkos-registry.ts` is exempt from the services import ratchet.
7. **Capability inputs are describable as JSON Schema**, with no transforms. The catalog and the API document render them, so a value is converted inside the handler.
8. **A new folder of capability definitions** (`services/core/*-doors/`) joins Security's path pattern in the same pull request that creates it. The release lead confirms its side of the computer wall.

## Amendment (2026-11-28, DOR-5313): `context.caller`

Added to decision 2, as spec `send-to-an-agent` §18.10 wrote it, and taking effect with that spec's step D1, which built it (the spec said D7; D1 landed first). Security (t1j) and the architect (t1m) ruled on it on DOR-5313.

One more server-made value sits beside the request facts: `context.caller`. It is a server-set typed union: person, agent, program, peer, each with its id. It never holds a key, a token, an address or a raw header, and a program's key never reaches a handler. It is filled only by the HTTP dispatcher, the outside MCP projection and the A2A routes, each from what its own gate verified, and never from a header, an input field or a tool argument. One builder derives it (`services/core/capabilities/context/caller.ts`) and mints it as a frozen pass that `registry.invoke` alone opens, so a caller built anywhere else is dropped. Unlike the yes/no facts it is also set on the outside MCP server and on A2A, which have their own gate. It is absent on in-session and in-process calls, and for an agent token that does not resolve, where a handler that needs it answers `caller_unidentified`. A handler that needs to know who is calling reads it. Spec `send-to-an-agent` §6.2 defines it and its order of kinds. D1 wires the HTTP dispatcher; the outside MCP projection and A2A set theirs in their own steps (D11, D12).

## Amendments (2026-11-29, a moved route keeps its Wi-Fi reach)

Decided with Security (t2d) and the architect (t1m) on DOR-4978, before the Wi-Fi batches move.

9. **A third network mode, `handler-rules`.** It is for a hand route that answered Wi-Fi on purpose. The mount lets the call through, and the handler keeps every Wi-Fi rule its hand route had. It grants nothing the hand route did not. The mount's one Wi-Fi rule is a single function, `mountRefusesWifi` (`routes/capability-wifi.ts`): an `act` or `destructive` capability with no mode is refused `not_from_wifi`. The mount and the census both run it. `handler-rules` is the only mode allowed behind a caller bar, and only on the approvals and cloud routes the baseline marks barred. A `handler-rules` capability has no MCP surface and no account-owner hold. A route its handler refused from Wi-Fi declares no mode and answers `not_from_wifi` ("Do this at this computer."). Such a route declares no caller bar and no front-door confirm-first hold. The order in the mount does not change. Callers that branch on the code are changed in the same pull request.
10. **Two more request facts: `fromWifi` and `wifiTurnHeld`.** They extend amendment 5's pinned list. Both are yes/no answers the mount works out from the gate's facts (`isFromWifi`, `wifiTurnHeld`), frozen, and never read from the input or a header. A `handler-rules` handler reads them for its rules: no raise, no yes or no standing yes, the turn limit, and no reason on a held Deny. The device sign-out handler (`DELETE /api/devices/sessions/:id`) reads `frontDoorOwner`; `fromWifi` must never replace it there.
11. **The reach is pinned per route.** `http/hand-routes/wifi-reach.baseline.json` holds one row per pending hand route: its reach (`list`, `refused`, `observe` or `handler-rules`), the rules its handler keeps, its caller bar, and a one-line reason. Security signs it. A row is written once, and leaves only when its route is deleted. `http/__tests__/wifi-reach-census.test.ts` checks these things. Every moved route's reach equals its row. The central Wi-Fi list agrees with every row. No mode is declared where the list makes it dead. A moved refused route declares no caller bar and no front-door hold. No `handler-rules` capability has an MCP surface. Every rule a moved handler keeps names a runnable test on the REST path and one on `/invoke`, never a skipped one or a comment. Every `no-yes` row proves `deny-runs`: a no from Wi-Fi still runs. The central list stays the only thing that refuses before routing; it is never derived from declarations. The three "Confirm it's you" routes stay hand routes; a password is never a capability input. The two routes that start a turn (`ui-action`, `command-intents`) move with DOR-5521.

## Amendments (2026-11-29, who a moved route acts as)

Decided with Security (t2d) and the architect (t1m) on DOR-4978.

12. **One more request fact: `managesNotifications`.** A yes/no answer: the caller's notification entitlement, as the hand routes asked it. It extends amendment 5's list. It lands with the Inbox and push doors (#4745).
13. **The caller's room author sits beside `context.caller`.** The HTTP dispatcher alone sets it, on a capability's own REST path only, by the same `resolveCaller` the room routes run, with read or write taken from the capability's declaration (`roomAuthorAccess`; a write when it says nothing). It holds an author id and kind and nothing else. It is worked out only when a handler asks. It refuses with the room routes' own answers, and the dispatcher sends that refusal whatever the handler does next. It agrees with `context.caller`: where `context.caller` names a party, it is that party's author, and where `context.caller` names nobody it is only the verified agent's own author or the person at this computer (a request from this computer, never Wi-Fi, a tunnel or remote access, carrying no account, key, agent token or approval token, while login is off or no owner exists yet). Where `context.caller` names nobody, it is never a signed-in account's author or another agent's, and a token that doesn't verify never gets one. It is absent on `/invoke`, MCP, in-session and in-process calls, where a handler that needs it refuses. It is not a request fact: amendment 5 stands.

## Amendment (2026-11-30, the A1 train): three more request answers

Decided with Security and the architect on DOR-4978. None of the three exists yet. Each lands in the same change as the first door that asks it (the device sign-out door, the project lookup door, and the other doors moved under the A1 rulings). It lands in `CapabilityRequestFacts`, with a row in the pinned key list in `capability-request-facts.test.ts`. Until it lands, no handler can ask it.

14. **Two more request facts and one request question.** They extend amendment 5's pinned list, and each is still a yes/no answer. The mount works each one out from the gate's facts, freezes it, and never reads it from the input or a header. All three are absent on MCP, in-session and in-process calls, where every answer counts as no.
    - `notAnAgentCaller`: yes when the caller is a person or a program, from `readCallerPrincipal`. It differs from `clearsAgentBar`, which a program does not clear.
    - `sameSiteRequest`: yes when the browser says the request came from the same site. A handler that kept a cross-site check on its hand route asks it. (Never built: replaced by markedCrossSite, amendment 15.)
    - `isOwnDeviceSession(targetId)`: the handler hands over the id it was asked to act on and gets back whether that is the caller's own device session. The caller's own session id never reaches the handler. The device sign-out handler asks it for its Wi-Fi rule and still reads `frontDoorOwner`, as amendment 10 says.

## Amendment (2026-12-01, DOR-4440): two request facts for the person bar, `markedCrossSite` and `trustedOrigin`

Decided with Security, the API lead and the architect on DOR-4440. Both land with their first door, the commands list, and are enforced by code and a pinned test.

15. **`markedCrossSite` replaces `sameSiteRequest`, and `trustedOrigin` is new.** Amendment 14 named `sameSiteRequest`; it was never built, and its name promised more than a server can see. Both facts extend amendment 5's pinned list, both are yes/no answers the mount works out from the gate's facts and freezes, and neither is read from the input.
    - `markedCrossSite`: yes only when a browser said the request came from another site. A request that carries no such word from a browser (a tool that is not a browser) is a no.
    - `trustedOrigin`: yes when the request named no `Origin`, or named one of this server's own trusted origins or hosts, by the same test the person bar runs. It is not the same answer as the first: a page on another origin of the same site is not marked cross-site and is not a trusted origin, and the hand routes refuse it.
    - **`markedCrossSite` is never a pass by itself.** It is the one fact here whose no is the permissive answer, so only the helper below may read it, and a census holds that. Everything else the bar needs fails closed.
    - **A bar made of several facts is a helper, not a fact.** The bar a person's first Send clears reads these two and the session facts through one helper (`firstSendBar`), which the hand routes and the capability both call and which answers pass or the reason. A missing word from the browser is not cross-site; the origin is still tested, and nothing passes on the first fact alone. The reason is never a request fact; facts stay yes/no.
    - Both are absent on MCP, in-session and in-process calls. There the helper has no facts to read and gives no pass.

## Amendment (2026-12-02, DOR-5595): the caller's binding, `callerBinding`

Decided with Security and the architect on DOR-5594 and DOR-5595. It lands with the canvas document routes' move to the capability mount, and is enforced by code and a pinned test.

16. **A verified agent's binding sits beside `context.caller`.** It is one opaque value the server makes from the credential an agent's call was verified with, so a thing a handler handed to that agent (a document token) stays tied to the same agent. The HTTP dispatcher alone sets it, from what the gate verified, on a capability's own REST path only. It is frozen, and worked out only when a handler asks.
    - It is never the credential, and cannot be turned back into one. A handler stores it and compares it for equality, and decides nothing else from it: not who the caller is, not what they may do. Who is calling is still `context.caller`.
    - It exists only for a verified agent. A person, a program key, a peer, and an agent token that does not verify have none, and a handler that needs one refuses.
    - It is absent on `/invoke`, MCP, in-session and in-process calls.
    - It is never written to a log, an audit row, an error or an answer.
    - It is not a request fact: amendment 5 stands, and the pinned list of yes/no answers does not grow. It has a pinned test of its own.

## Amendment (2026-12-30, DOR-5549): the mini app's own doors, `callerBar: 'mini-app'`

Decided by the architect on DOR-5549, for the routes moved under DOR-4978. It is built and enforced by code and pinned tests.

17. **A mini app's own routes sit behind one caller bar, `mini-app`.** They are its saved data, secrets, settings and video links, `api.forward` and `api.rooms`. The capability names one door from a closed list (`miniAppDoor`, `packages/shared/src/capability-mini-app-bar.ts`), and the mount runs that door's check on the real request, for the mini app the path names (`routes/mini-app-bar.ts`).
    - **The path says which mini app it is, and the caller is a person or an agent.** The bar does not prove which mini app's code made a call. The `X-DorkOS-Extension` header may only refuse: a write stamped with another mini app's id is refused, a call with no stamp is read as the app's own, and nothing is allowed because of the header.
    - **Who passes:**

      | Doors                                                                       | Who passes                                                                                                                                    |
      | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
      | `own-write` (saved data, secrets, settings)                                 | An agent DorkOS verified. With login on, anyone else needs a person's session, so an API key alone does not pass.                             |
      | `window` (a video link)                                                     | A person's own DorkOS window. Never an agent or an API key.                                                                                   |
      | `forward-send`, `forward-allow`, `forward-drop`, `forward-read`             | The owner (with no owner account yet, the person at this computer), through a mini app that is turned on and asks to forward. Never an agent. |
      | `forward-agents-read`, `forward-agents` (the agents a mini app forwards to) | A person, for an installed mini app. A change also needs a mini app that asks to forward. Never an agent.                                     |
      | `room-read`, `room-reply`, `room-cursor`                                    | A person, through a mini app that is turned on and asks for rooms. An agent uses the room routes, as itself.                                  |

    - **Passing leaves a proof in its own slot** (`services/core/capabilities/context/mini-app-pass.ts`). It names its door and its mini app, so it opens that one door for that one mini app. It is never a person proof, because an agent passes `own-write`. Where a door works out who is calling, the handler reads it from the proof as `context.miniApp`.
    - **Only the route's own path answers.** Through `/invoke`, MCP, in-session and in-process calls there is no proof, and the call is refused before its input is read.
    - A new door is an edit to the closed list, with its routes named.

Terminology (2026-12-01): this record says Wi-Fi; the product now says network, since the same listener carries wired and VPN (Tailscale) devices (DOR-5135). A later change renames the code names.

Names (2026-12-02, DOR-5598): the code names above now say network. The text above keeps the old ones, so read them this way:

- `isFromWifi` is `isFromNetwork`; `matchWifiRefusedRoute` and `WIFI_REFUSED_ROUTES` are `matchNetworkRefusedRoute` and `NETWORK_REFUSED_ROUTES`, in `services/core/auth/sessions/network-level.ts`.
- The request facts `fromWifi`, `wifiTurnHeld` and `heldWifiOwner` are `fromNetwork`, `networkTurnHeld` and `heldNetworkOwner`.
- `routes/capability-wifi.ts` and `mountRefusesWifi` are `routes/capability-network.ts` and `mountRefusesNetwork`; `CapabilityWifiMode` and `WIFI_MODE_CAPABILITY_IDS` are `CapabilityNetworkMode` and `NETWORK_MODE_CAPABILITY_IDS`.
- `services/core/auth/sessions/wifi-raise-guard.ts` is `network-raise-guard.ts`; `wifi-reach-proofs.ts` and `wifi-reach-census.test.ts` are `network-reach-proofs.ts` and `network-reach-census.test.ts`.
- The capability's network mode field, `wifi`, is `network`, with the same three values. The server reads it and never sends it.
- `http/hand-routes/wifi-reach.baseline.json` is `network-reach.baseline.json`, its rows unchanged.

## Amendment (2026-12-30, DOR-5540): a confirmed call runs what its sheet was bound to, `context.bound`

Decided with Security and the architect on DOR-5540. It is built and enforced by code and pinned tests.

18. **A `front-door` hold may declare `runsBound`, a schema for what its sheet binds.** The registry checks the sheet's `bound` against it, copies and freezes it, hashes that copy into the request code, and hands the same copy to the handler as `context.bound` once the person confirms. The schema only checks: a `bound` it would refuse or change fails the ask with a plain 500 that says nothing of the value. Only the registry sets `context.bound`. A confirmed call without one runs nothing. The owner still comes from the confirming request, never from `bound`.

## Amendment (2026-12-29, DOR-5542): answers about the caller, `http.callerFacts`

Decided with Security on DOR-5542. It lands with the approval answers' move to the capability mount, and is enforced by code and a pinned test.

19. **A capability may declare `http.callerFacts`: answers about its caller that the mount works out from the request.** The names come from a closed list (`packages/shared/src/capability-http-answers.ts`), and a handler reads only the ones it declared.
    - `mayAllowPaidRun` is one: yes or no, whether this caller may say yes to a paid run.
    - It is worked out when the hold or handler first reads it.
    - It is absent on MCP, in-session and in-process calls, where it counts as no.

## Consequences

### Positive

- The person-only rule lives in one place, so no path can skip it, and a reviewer checks one field instead of reading each handler.
- Handlers can make owner and person decisions without ever seeing a credential.
- Network reachability is declared and pinned, not implied by a route's position in the chain.

### Negative

- Moving a route takes more than moving code: each one needs an exposure decision and a review, so A1 moves in small batches.
- Two network modes and a confirm-first hold add surface fields the mount must enforce and test.

### Neutral

- Routes that need a facility the mount lacks (the person-held network mode, confirm-first) wait on the pending list until it exists, rather than moving with a weaker check.
