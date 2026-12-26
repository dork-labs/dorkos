/**
 * The drift gate that would have caught DOR-467, and its sibling on
 * `PATCH /api/config`.
 *
 * ## Why this shape, and what the previous shape could not see
 *
 * Enforcement used to be proven by a hand-maintained list of adapter paths
 * (`GATED_ADAPTER_PATHS`), each needing a probe. That list can only fail for a
 * path somebody already thought to put on it. Both real defects were paths that
 * were never on it: the legacy marketplace routes reached an uninstall with no
 * tier check, and `PATCH /api/config` reached `applyConfigPatch` with none of the
 * operator-only write policy its capability twin enforces. Nothing was missing
 * from the list, so the list stayed green.
 *
 * So this scan inverts the question. Instead of "is every surface we listed
 * gated?", it asks **"who can reach the guarded thing at all?"** — and pins that
 * answer. Each entry below names a PROTECTED EFFECT (a function that mutates
 * posture-bearing or irreversible state) and the exact set of production modules
 * allowed to call it. A new route, service, or adapter that reaches one of them
 * turns this test red and has to justify itself in review.
 *
 * The two halves are complementary and neither subsumes the other:
 *
 * - The conformance suite's `checkRegistryGateConformance` proves the gate is
 *   INSIDE `registry.invoke`, so anything reaching a capability through the
 *   registry is gated by construction — including adapters that do not exist yet.
 * - This scan covers what that cannot see: code that reaches the underlying
 *   effect WITHOUT touching the registry, which is exactly what both defects did.
 *
 * ## The list is the limit, and it is not complete
 *
 * Be honest about what this buys. It does NOT close the defect class; it narrows
 * it from SURFACES to EFFECTS. That is a real improvement — effects are fewer,
 * change far more slowly than the routes that reach them, and both known defects
 * touched an effect that is listed — but a scan cannot fail for an effect nobody
 * added, which is the same shape of hole `GATED_ADAPTER_PATHS` had one level up.
 *
 * That is not a theoretical worry: this file used to carry a live counterexample,
 * the ungated marketplace SOURCE routes, sitting in the prose because nobody had
 * decided what to do about them. They are gated now and listed below (DOR-502), so
 * the honest general statement is what remains — an effect is covered from the day
 * somebody adds it here, and not before. When you find the next one, add it rather
 * than describe it.
 *
 * ## What it does not catch
 *
 * A textual scan. It sees a call spelled the way the allowlist spells it, so an
 * alias (`const f = applyConfigPatch; f(...)`) or a dynamic dispatch slips past.
 * That is an acceptable floor: the defect class this exists for is an honest new
 * route calling an obvious function, twice now, not somebody smuggling one.
 *
 * @module services/core/capabilities/__tests__/gate-bypass-scan
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { codeOnly } from '../../../../../../../scripts/lib/code-only.mjs';
import { IDENTITY_PROTECTED_EFFECTS, type ProtectedEffect } from './bypass-identity.js';
import { DOE_CREDENTIAL_EFFECTS } from './doe-credential-effects.js';

/** `apps/server/src`, resolved from this file rather than from the cwd. */
const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

const PROTECTED_EFFECTS: ProtectedEffect[] = [
  {
    what: 'writes user config, including the settings that decide who can reach this instance',
    call: 'applyConfigPatch(',
    allowed: {
      // Narrowed to ONE caller by DOR-1247. It used to be two — the REST route
      // and the capability handler — each running its own copy of the policy,
      // which is how `dorkos config set` came to run none of it. Now the bars,
      // the consent door and the audit line live in one function and every door
      // goes through it, so the entry below is what this list is really pinning.
      'services/core/operator/config-write.ts':
        'the guarded step — runs the login bar, the operator bar, the Full-autonomy consent door and the audit line before this is reached, and cannot be called without a caller authority',
      'services/core/operator/config-patch.ts': 'the definition itself',
    },
  },
  {
    // This scan reads `apps/server/src` only, so it cannot see the third caller:
    // `packages/cli/src/config-commands.ts`, which is `dorkos config set`. That
    // one is covered by the entry below instead — the authority it passes is the
    // permissive one, and this scan CAN prove no server surface reaches for it.
    what: 'writes user config through the guarded step, whose bars are only as strong as the authority the caller hands it',
    call: 'applyGuardedConfigWrite(',
    allowed: {
      'routes/config-patch-http.ts':
        'the settings write behind `config.update` on `PATCH /api/config` (DOR-4355, DOR-4978) — its authority is built from the request (`routes/config-write-authority.ts`), refusing operator-only paths for any caller that is not a trusted caller (DOR-467), and with login on for any caller without a session cookie (DOR-505); a lasting access change is also held for the owner to confirm, and the authority is rebuilt from the confirming request before the write',
      'services/core/operator/operator-tool-handlers.ts':
        'the agent capability — OPERATOR_TOOL_AUTHORITY refuses operator-only paths unconditionally (DOR-488)',
      'services/core/operator/config-write.ts': 'the definition itself',
    },
  },
  {
    // The RAW writer, one layer beneath both entries above, added by DOR-1507.
    //
    // `configManager.set` takes a section and replaces it, with no policy, no
    // consent door and no audit line of its own. `config-write.ts` calls that
    // shape a **purpose-built writer** and licenses it deliberately: a writer
    // that moves one known setting as part of doing something else sits behind
    // its own feature's gate, which is often stricter than the config policy,
    // and re-running the path bars there would refuse it its own job. The
    // bargain is that it owes two things instead — its own gate, and
    // `logConfigWrite`. `contributing/configuration.md` carries the same list
    // as a table under "Who writes your config".
    //
    // So this entry is not "nobody may call it". It is **the list itself**,
    // pinned. DOR-1507 was filed because `extensions.enabled` / `disabled` /
    // `approvedToRun` are all `operator-only` in `config-write-policy.ts` and
    // the extensions manager writes them straight through here — true, and by
    // design, but nothing anywhere could tell that from a check. The real
    // defect that shape hides is at the DOOR: `PUT /api/extensions/:id/enabled`
    // and `/disable` ran no bar at all, so an agent could flip an operator-only
    // setting through a plain HTTP call while the config route refused it the
    // same write. Exactly the DOR-1738 tunnel shape, one router over.
    //
    // A new writer landing here is therefore not automatically wrong — it has
    // to answer, in review, the two questions the bargain asks: which gate
    // stands in front of it, and does it leave a line. That is the whole value;
    // before this entry, a new one landed silently.
    what: 'replaces a whole config section with no policy and no consent door, which is why every writer that does it owes its own gate and an audit line',
    call: 'configManager.set(',
    allowed: {
      'services/extensions/removal/extension-removal.ts':
        'drops the "Not now" and on/off choice recorded for one extension id, only from removeExtension and forgetStaleApproval, whose only callers are DELETE /api/extensions/:id/installation and POST /:id/forget in routes/extensions-removal.ts: both run the id check and refusedNotAPerson (agents 403, other sites refused, pinned in extensions-load-approval.test.ts) before it, and each leaves a config.extension_updated Activity row; it only ever forgets (logConfigWrite: "removing an extension" / "forgetting the approval of an extension that is gone")',
      'services/extensions/pin/path-trust-edits.ts':
        'pins or unpins one path-trust approval from what the scan read, never from a caller: only the digest moves, on a copy already approved, and it follows the agent’s own level (logConfigWrite: "an extension following its agent")',
      'services/core/operator/config-patch.ts':
        'the one general-purpose merge, reached only through applyGuardedConfigWrite — the two entries above are what pin that',
      'startup/steps/telemetry-extensions-runtimes.ts':
        'the first-run telemetry notice, at boot (logConfigWrite: "the first-run telemetry notice"), and the destination store\'s writes of telemetry.destinations alone, only for the person-only, front-door telemetry.* destination capabilities (logConfigWrite: "where usage data goes", DOR-5000), and writeAccountLinkChoice, telemetry.linkAnalyticsToAccount alone, only for the person-only, front-door telemetry.set_account_link door, whose yes waits for "Confirm it\'s you", records the choice, sends nothing and joins no event to the account until the next link (logConfigWrite: "linking usage data to your account", DOR-5723)',
      'startup/steps/late-routes.ts':
        'the profile route setter, behind the profile route (logConfigWrite: "the profile route"). Moved out of index.ts unchanged',
      'routes/telemetry-card.ts':
        'writes only telemetry.channelNotice, the record that the first-run sharing card rendered (ADR 261122-133041), behind refusedNotAPerson and isOwnOriginJsonWrite, and only what channelNoticeAfterCard decides, and only with the computer owner\'s session or the desktop card key; a record never beats a stored answer or a kill switch, and stands in for an answer only on an `inform` build (logConfigWrite: "the first-run card")',
      'startup/steps/search-relay-mesh.ts':
        "the boot-time permission upgrade sweep's settings write (spec `agent-permissions` D13), merged onto the stored `permissions` section so a field the sweep does not know is kept. Moved out of index.ts unchanged",
      'startup/marketplace.ts':
        'the dev-link approvals writer: records what a person approved on the link card for a linked folder, behind the link flow (logConfigWrite: "linking a folder"). Moved out of index.ts unchanged (DOR-2821)',
      'routes/config.ts':
        'writeDefaultAgent, behind `config.set_default_agent` on PUT /agents/defaultAgent (DOR-4978) — a name, not a posture, and the operator-only paths on this router go through the guarded step instead (logConfigWrite: "the default-agent route")',
      'routes/tunnel.ts':
        'start/stop — `tunnel.*` IS operator-only, so start runs the cookie bar then the agent bar before reaching here; stop (`tunnel.close_tunnel` on the mount) runs neither on purpose, because stopping only narrows exposure (DOR-1738). Also the host `remote-access.select_mode` runs for `off`: it writes `tunnel.enabled: false` only after the front-door bar the mount runs first; it only ever narrows (logConfigWrite: "turning remote access off")',
      'services/core/lan-access/index.ts':
        '`writeLanAccessSetting`, the one writer of `server.lanAccess` (DOR-2930), operator-only. Two callers: `POST /api/lan-access`, which runs the cookie bar, the trusted-caller bar, the environment bar and `canExpose` before writing `true` and no bar for `false` (it only narrows, as `DELETE /api/tunnel`); and the controller, which only ever writes `false` when login is off. logConfigWrite: "Network access"',
      'routes/runtimes-doe-setup.ts':
        'PUT /api/runtimes/doe/inference writes only the fixed DorkOS inference metadata leaf after the loopback and refuseUnlessAccountOwner bars: identified agents and approval-token requesters are refused in every posture; under login an install-owner cookie is required. logConfigWrite records the before/after runtimes section as the DorkOS model setup. Moved with its routes from services/runtimes/connect/doe-setup-router.ts when they left Express (DOR-2802); the bars run on the request facts the Hono chain resolved, the same ones the Express pair carried',
      'services/core/agent-creator.ts':
        'records the agent it just created as the default (logConfigWrite: "the agent creator")',
      'services/core/auth/cloud-link/cloud-link-config.ts':
        'the account link\'s config port, moved out of cloud-link.ts (DOR-4991): stores the token this instance was linked with, behind the link flow; an unlink, and a new key replacing a held one, also narrow `cloud.remote` with `withdrawnRemoteState` (logConfigWrite: "the account link" / "unlinking this instance")',
      'services/core/config-port.ts':
        "the computer-side narrow config writer (C20, spec `computer-side-starts-alone` §5.4): `configReadWriter().set` refuses at run time any section but `runtimes` and `providers` (the runtimes' own settings and credential references), so no computer file can reach `permissions`, `extensions` or another operator-only section through it, even with a cast. Its callers are the runtime writers that used to call `configManager.set` through a `config` alias the scan did not see (`runtimes/claude-code/claude-config-dir.ts`, `runtimes/connect/credentials.ts`, `persist-provider-credential.ts`, `doe-credentials.ts`); each still sits behind its own route bar and leaves its own logConfigWrite line, as before",
      'services/core/remote/remote-state.ts':
        'the one writer of `cloud.remote` (DOR-2086), behind `updateRemoteState(`, whose callers are pinned in their own entry below. It spreads the stored `cloud` section and replaces only `remote`, validates the whole record (a raw secret fails the reference pattern; `managed` needs an active enrolment), and never reads or writes `tunnel` (logConfigWrite: the caller-named subsystem)',
      'services/shapes/shape-services.ts':
        'records which Shape is active, reachable only through applyShape, which is itself on this list and tier-gated at routes/shapes.ts (DOR-625)',
      'services/heartbeats/triage/triage-mount.ts':
        'records what a PERSON answered to the one-time "Run cheap checks on DorkOS credits?" offer (spec `heartbeats` §6.3): `heartbeats.triageOnCredits` is operator-only and reached only through `heartbeat.choose_triage_credits` (`triage/triage-credits-capability.ts`), a person-only, confirm-first capability behind the account owner bar, so no agent can say yes; every answer leaves a `heartbeat.config_changed` audit row',
      'startup/computer-asks.ts':
        "builds the config store behind the one door the space side writes standing consent decisions through (`services/core/approvals/computer-asks/consent-config.ts`, spec `computer-side-starts-alone` §5.7); computer-side code never writes these leaves, it asks through the asks port or reports a decision the space side writes. Package hooks: records what a PERSON decided about a package hook — a yes from the approval card or from `dorkos harness sync --fix --allow-hooks`, a no from the card, and a revoke from `dorkos harness hooks --revoke`. Both leaves (`harness.approvedHooks`, `harness.refusedHooks`) are operator-only, and the approval route is the gate in front of the card (DOR-522, DOR-1849). Agent folder settings: records which state of an agent's own folder settings (hooks, .mcp.json, its agent file's MCP servers and account) may run: a yes or a no from the approval card, whose route is the gate in front of it. Three writes no card answers, none of which lets an agent approve its own change: an agent with no record at all is pinned once to what its folder already holds (its person's setup before the upgrade); a change a PERSON made through DorkOS (the agent PATCH route behind clearsTheAgentBar, an mcp.* verb a person approved at its card, the hook projection after a person approved a package's hooks) moves only that part, and only when the part matched the stored yes just before the write. All three leaves (`harness.approvedFolderConfig`, `harness.approvedFolderConfigParts`, `harness.refusedFolderConfig`) are operator-only (DOR-3068). Repo settings: records which repo and worktree settings outside an agent home may run (a worktree's settings.local.json, an .mcp.json or committed hooks that differ from the default branch): a yes or a no from the approval card, whose route is the gate in front of it, keyed by content only. The one write no card answers is the default-branch commit DorkOS compared a repo against, taken only when the recorded one is in its history (or on first sight); a branch moved anywhere else is not taken until a person's yes on the card raised against it. All three leaves (`harness.approvedRepoConfig`, `harness.refusedRepoConfig`, `harness.repoBaselines`) are operator-only (DOR-3298). Agent folder allow lists: records what a PERSON decided about an agent folder allow list: a yes or a no from the approval card, whose route is the gate in front of it. The one write no card answers is a list that only LOST rules since a stored yes, recorded as the narrower yes; it can only remove what runs. All three leaves (`permissions.approvedFolderAllows`, `permissions.refusedFolderAllows`, `permissions.approvedFolderAllowRules`) are operator-only (DOR-3039). Global sharing: records which agent tools a PERSON chose to share their all-projects packages with — written only by `dorkos harness global --enable` and `--disable`, two explicit verbs somebody types, and never by a read-only path or by the boot pass, which cannot ask and does not (DOR-1924). Both leaves (`harness.global.harnesses`, `harness.global.askedAt`) are operator-only and sit under the `reach` stake, because the list is what decides whether DorkOS puts a link in a home directory at all (logConfigWrite: \"dorkos harness global --enable\" / \"dorkos harness global --disable\")",
      'services/extensions/pin/extension-scaffold-approval.ts':
        'approves the extension an agent just scaffolded with `create_extension`, and only under the Trusted posture (ADR 261006-225605 item 5): never an id the person dismissed, and path- and permission-bound, so a copy elsewhere or a widened manifest still waits. Then pins its screen code to the bundle built from exactly the scaffolded files, which only narrows what loads (DOR-3068). Moved out of extension-manager.ts (Hard Rule 9) (logConfigWrite: "approving an extension an agent created" / "pinning the screen code of an extension an agent created")',
      'services/mesh/seed-open-mesh.ts':
        'a boot step no request reaches: once per install it opens the mesh between our own agents and stamps `permissions.trustedStoresAppliedAt`, a bookkeeping leaf that grants nothing (spec `trusted-by-default-flip` §5.3)',
      'services/extensions/extension-manager.ts':
        'four writes into `extensions`, all three of whose leaves are operator-only, so each is listed with the gate that stands in front of it: enable/disable are reached only from the three callers on the `extensionManager.enable(` and `.disable(` entries below, every one of them gated; approveToRun only from `extensions.approve_run` and `extensions.approve_set` (`services/extensions/http-capabilities/extension-approve-capabilities.ts`), behind the person bar, and a yes to another copy or other files also drops the old copy\'s rooms and forward agents (DOR-4573); forgetRunApproval only from the person-only extension capabilities beside them and from a marketplace uninstall, and it only ever REMOVES an approval and the rooms granted with it (logConfigWrite: "the extensions manager" / "approving an extension to run" / "withdrawing an extension run approval")',
      'services/extensions/pin/extension-approval-upkeep.ts':
        'three scan-time writes into `extensions` (operator-only) that no request reaches: binding an id-only approval the 0.126.1 migration listed to the direct install (DOR-2383), ratcheting a full-access approval down to the set a subprocess copy declares (DOR-2686), and pinning a pre-DOR-3068 path-only approval to the digest of the files it runs, once. None widens what an approval covers. And "Stop trusting" (`untrustSourceApprovals`), reached only from `ExtensionManager.untrustSource`, whose only caller is the person-bar `DELETE /api/extensions/trusted-sources` route: it only narrows, pinning each running copy to its own files. Moved out of extension-manager.ts (Hard Rule 9) (logConfigWrite: "recording which copy an earlier extension approval was for" / "recording what an extension approved for full access now declares" / "pinning earlier extension approvals to the files they run" / "no longer trusting a code source")',
      'services/extensions/pin/slots-backfill.ts':
        'one scan-time write into `extensions` (operator-only) that no request reaches: `backfillSlotlessApprovals`, run from `upkeepApprovals` on the scans before `settleLegacyApprovals` clears the `legacySlotless` list the 0.140.0 migration wrote (DOR-4891). It only ADDS `slots` to an approval whose stored set has no `slots` key at all, and only the places its approved files declare that the client already showed before DOR-4282 (never canvas or inbox), when those files are pinned to a digest stored before the scan and unchanged since, the copy is approved, on, installed and allowed to run, and no agent approved it on its own. No other field changes, so it never widens what an approval reaches. One write, and one `extension.slots_backfilled` audit line per app (logConfigWrite: "recording the places earlier extension approvals cover")',
      'services/extensions/pin/pin-moves.ts':
        'the one writer of moved pins, `writePinMoves`, with two callers. First, a scan-time write into `extensions` (operator-only) that no request reaches: `repinPlacesOnlyUpdates` in places-only-update.ts, run from `placeSnapshots` on every rescan. It moves a copy\'s pin, and a person\'s yes that matched the old pin, to the new digest only when two digest-verified snapshots differ by nothing but added places in the manifest, its version, and (for a dork-apps rebuild) the build banners and `BUILD.json` the build tool restamps (DOR-4282), and never for an approval that recorded no places. When it adds no place, the same write re-keys a person\'s "Not now" for that copy\'s old version to the new one, so a version bump alone never brings back a card they put off. The approved permission set is unchanged and the new places stay waiting, so it never widens what an approval covers. One write, and one `extension.pin_moved_places_only` audit line per moved pin (logConfigWrite: "keeping an app approved through an update that only adds places") Second, `createUpdateApprovals` in update-carry.ts (DOR-4987), reached only through the `UpdateApprovalsPort` the composition root gives the plugin install flow, between the extension manager\'s scans, and only for an `ApprovalCarry` instance `installer/update.ts` planned for an update held to the content hash a person approved on the update card; no request body can carry one. It moves an existing digest pin, and a person\'s yes that named the old pin exactly, to the files that update landed, only when the plugin folder hashed to the approved pin before the update, the approval is unchanged since, and every landed file outside npm\'s output is byte-identical to a file of the approved package (hashed in memory and proved against that content hash) or to one the person kept; its revert, run only when that install rolls back, puts back the approval it replaced, and only while the stored one is still exactly what the carry wrote. Neither caller touches the approved permission set or places, so wider reach and new places still wait for a person. One write per call, and one audit line per moved pin (`extension.pin_moved_places_only` / `extension.pin_moved_by_update` / `extension.pin_restored`; logConfigWrite: "keeping an app approved through an update that only adds places" / "keeping an app approved through an update a person approved" / "putting an app approval back after its update rolled back")',
      'services/extensions/pin/stale-approvals.ts':
        'one scan-time write into `extensions` (operator-only): `dropStaleApprovals`, reached only through `ExtensionManager.rescan` (via `dropGoneExtensions`), beside the upkeep above, so on every rescan: start, reload, install, a working-directory or project change, a trust change, a dev link. It only REMOVES what DorkOS remembers about an extension that is plainly gone (no scan found the id, its recorded folder is missing, that folder\'s parent still exists): its run approval, source, permission set, `enabled` entry, rooms and forward agents. A person\'s `disabled` and "Not now" stay, and so do their Blocked and Ask tool settings; a reinstall asks again. Writes one `extension.stale_approval_dropped` audit line per id as DorkOS (DOR-4305) (logConfigWrite: "dropping approvals for extensions that are no longer installed")',
      'services/extensions/forward/person-forward.ts':
        'one write into `extensions.forwardAgents` (operator-only, DOR-3325): `setForwardAgents`, reached only from `PUT /api/extensions/:id/forward-agents` and `POST /api/extensions/:id/forward/pending/:pendingId/allow` in `routes/extensions-forward.ts`, which run `refusedNotAPerson` (the extensions person bar) and the stricter forward bar before it respectively, and only accept agents Mesh knows (logConfigWrite: "choosing the agents a mini app forwards to")',
      'services/extensions/rooms/extension-room-access.ts':
        'one write into `extensions.roomAccess` (operator-only, DOR-3017): `setAllowedRooms`, reached only from `PUT /api/extensions/:id/room-access` in `routes/extensions-rooms.ts`, which runs `refusedNotAPerson` (the extensions person bar) before it, and only accepts rooms the caller is a member of (logConfigWrite: "choosing the rooms a mini app may use")',
    },
  },
  ...DOE_CREDENTIAL_EFFECTS,
  {
    // The sibling `configManager.set` has, and the more dangerous one: it takes
    // a dotted PATH from its caller, which makes it a general-purpose door in
    // the exact sense `config-write.ts` defines — it can be pointed at
    // `auth.enabled`, at `extensions.approvedToRun`, at anything. It carries no
    // policy, no consent door and no audit line.
    //
    // Its general-purpose callers are `dorkos config set` and `dorkos config
    // edit`, out in `packages/cli`, which this scan cannot read (and which are
    // covered instead by the LOCAL_OPERATOR_AUTHORITY entry above, plus
    // `configManager.setDot`'s own place in the CLI's flow). So the allowlist is
    // CLOSED to any server caller that takes its path from a request, the same
    // way `sourceManager.setEnabled(` is: the obvious next route on any router
    // — "let me just set this one path" — arrives ungated and, without this
    // entry, invisible. With it, it turns this red until its author says which
    // door it is and what refuses an agent at it. The one entry below is a
    // purpose-built writer: it names a single fixed leaf, behind its own gate,
    // and leaves a log line.
    what: 'writes ANY config path the caller names, with no bar, no consent door and no audit line — a general-purpose door with none of what a door owes',
    call: 'configManager.setDot(',
    allowed: {
      'routes/runtimes.ts':
        'POST /claude-code/accounts/found/dismiss, which names ONE fixed path, `runtimes.claudeCode.dismissedFolders`, never a caller-supplied one, so it is not the general-purpose door this entry watches. That leaf is operator-only, so the route runs both bars from `PATCH /api/config` for such a leaf, in the same order (the cookie bar under login, then the agent bar), before reaching here. It is a purpose-built writer in the sense `config-write.ts` defines (one fixed leaf, its own gate, a log line), and it only ever hides a folder from a prompt (logConfigWrite: "the found-folders route")',
    },
  },
  {
    // Same reasoning, opposite verb. `reset` puts a section — or the whole file
    // — back to defaults, which `safe-defaults/protected-state.ts` makes mostly
    // protective but not entirely: `reset('telemetry')` is documented as
    // literal, so a named section really does go back, and a caller that could
    // name one could undo a person's answer. No server module reaches it; the
    // CLI's `dorkos config reset` does, and is listed in
    // `contributing/configuration.md` under "what still writes without a line".
    what: 'puts a config section, or the whole file, back to defaults — including the one section whose reset is documented as literal',
    call: 'configManager.reset(',
    allowed: {},
  },
  {
    // Watched from DOR-1507, one layer above `configManager.set(`, because the
    // section that write lands in is `operator-only` in all three of its leaves
    // and the gate that makes each caller safe lives at the caller, not here.
    //
    // The severity is capped and should be stated that way rather than
    // inflated: turning an extension ON does not by itself run its code.
    // `extension-server-lifecycle.ts` re-asks `mayRunExtensionCode` against
    // `extensions.approvedToRun`, which only a person writes (DOR-516). What it
    // DOES do is re-arm an extension whose code a person approved and then switched
    // off (approval survives a disable), so an ungated enable really reverses a
    // human decision, but is no arbitrary code-execution primitive.
    what: 'turns extension code on or off, writing the operator-only `extensions.enabled` / `extensions.disabled` around the door that enforces that; re-enabling an already-approved extension starts its server half again',
    call: 'extensionManager.enable(',
    allowed: {
      'services/extensions/http-capabilities/extension-switch-capabilities.ts':
        '`extensions.enable_extension` (and `extensions.disable_extension` below), served by the capability mount (DOR-4978) — runs the same person bar as the approval routes beside it (DOR-1507): the trusted-Origin bar, the cookie bar under login, then the agent bar in both postures',
      'services/marketplace/flows/install-plugin.ts':
        'turns on the extensions a package it just installed brought with it; reaching it at all means already having cleared the install tier gate at routes/marketplace/package-actions.ts',
      'services/shapes/apply-shape.ts':
        'applies a Shape that DECLARES which extensions it wants; the ids come from installed content, not from a caller, and applyShape is itself on this list and tier-gated (DOR-625)',
    },
  },
  {
    // Split from `enable`: the two are NOT symmetric in who calls them, and a
    // shared entry would hide that uninstall reaches `disable` and nothing else.
    //
    // Gated in the narrowing direction too, and that is a decision. The tunnel
    // route leaves `/stop` ungated because stopping only narrows exposure; the
    // approval route gates `revoke` anyway, "so nothing can be silently
    // switched off". Extensions follow the approval route, because
    // `operator-only` is a rule about PATHS and never about values —
    // `config-write-policy.ts` says so and its drift guard pins it — so an
    // agent may not turn a person's extensions off on their behalf either.
    what: 'turns extension code off, writing the same operator-only leaves; refused for an agent in this direction too, because operator-only reads paths and never values',
    call: 'extensionManager.disable(',
    allowed: {
      'services/extensions/http-capabilities/extension-switch-capabilities.ts': 'see enable above',
      'services/marketplace/flows/install-plugin.ts':
        'rolls back extensions it turned on when the rest of an install failed',
      'services/marketplace/flows/uninstall/side-effects.ts':
        'turns off the extensions a package being removed brought with it, behind the uninstall tier gate (uninstallFlow.uninstall is itself on this list)',
      'services/shapes/apply-shape.ts':
        'turns off the extensions the PREVIOUS Shape turned on; same gate as the enable entry',
    },
  },
  {
    // Listed separately because it reaches `enable` through `this.`, which the
    // entry above cannot see — the scan matches a receiver, and an internal call
    // has none. Found by tracing callers for DOR-1507, not by the scan, which is
    // the module TSDoc's point about what a list of effects can and cannot buy.
    //
    // This is the ONE agent-reachable write to `extensions.enabled` that
    // survives DOR-1507, and it survives on a single load-bearing mechanism.
    // Name that mechanism exactly, because the first version of this entry named
    // the wrong one and the entry was false as written.
    //
    // **The mechanism: `scaffoldExtension` refuses an id that is taken in EITHER
    // scope.** Not "an id that already exists" — that was the false claim. The
    // check used to run against the one root the caller's `scope` selected, and
    // `scope` is an argument of this very tool, so the caller picked which root
    // got checked. Both consequences were reproduced:
    //
    //  - **Re-arm.** Person approves `foo`, then turns it off. The agent
    //    scaffolds `foo` in the OTHER scope and `createExtension` enables that
    //    id — restarting the person's own approved server half. The planted copy
    //    never had to win discovery; the config write was the whole effect.
    //  - **Squat.** `extension-discovery.ts` ignores a project copy whose id is
    //    core or currently approved — but that guard is conditional on the very
    //    approval it protects. After a REVOKE the planted copy wins the id, so a
    //    person re-approving the name they recognise approves the agent's code.
    //    Exactly the "different code under a familiar name" trap that
    //    `forgetRunApproval` closes on the uninstall path, reached by another
    //    road.
    //
    // With the either-scope refusal in place the id really is new, and only then
    // does the rest of the argument hold: a new id is absent from
    // `extensions.approvedToRun`, so `mayRunExtensionCode` refuses its server
    // half and `readBundle` refuses to serve its browser half. What the agent
    // gets is a row in the person's list saying "on", waiting for the approval
    // only they can give. The tool stays tier `act` because the dev loop is edit
    // → test → reload and a card per compile error is the routine-card harm this
    // repo refused on DOR-504/506.
    //
    // **Invalidation conditions — redo this argument if any of these changes:**
    //  1. `scaffoldExtension` stops refusing an id taken in the other scope, or
    //     grows a third root that is not checked (a new scope, a plugin dir).
    //  2. `createExtension` stops calling `scaffoldExtension` first, or starts
    //     enabling an id it did not itself create.
    //  3. Enabling starts implying anything about RUNNING — i.e. ANY
    //     `mayRunExtensionCode` call site stops gating. Enumerate them from the
    //     source rather than from this list, which is a snapshot: today there are
    //     three, one per place code could execute — `extension-server-lifecycle.ts`
    //     (the server half), `extension-manager.ts` `readBundle` (the browser
    //     half, withheld so agent-authored JavaScript never runs on the page and
    //     spends the session it finds there) and `extension-test-harness.ts` (the
    //     `test_extension` tool, refused ahead of the compile). A fourth use in
    //     `extension-manager-types.ts` is the `toPublic` projection, which
    //     reports the verdict rather than enforcing it.
    //  4. The discovery merge starts letting a project copy win an id that is
    //     core or approved.
    // Pinned by `extension-scaffolder.test.ts` → "an id already taken in the
    // other scope", which fails on condition 1 directly.
    what: 'scaffolds an extension and turns it on in one step, which is the one path to `extensions.enabled` an agent can reach unaided',
    call: 'createExtension(',
    allowed: {
      'services/extensions/builder-tools/create-extension-tool.ts':
        "the `create_extension` capability, tier `act`, gated by the registry under its old name (its handler, moved from Claude Code's folder in C9b). Ungated by its own handler, and safe ONLY because `scaffoldExtension` refuses an id taken in any root it writes to, and for an agent any id DorkOS knows (DOR-1507, DOR-3068) — so the id it enables is genuinely new, therefore never in `extensions.approvedToRun` unless the Trusted scaffold approval just wrote it for exactly that new folder and its files. Read the invalidation conditions above this entry before adding a second caller or a third scope",
      'services/extensions/extension-manager.ts': 'the definition itself',
    },
  },
  {
    // The one entry here whose allowlist holds nothing but the definition, and
    // the reason is worth stating: it is watched for who must NEVER reach it.
    //
    // `LOCAL_OPERATOR_AUTHORITY` clears both bars. That is right for
    // `dorkos config set`, where the caller IS the person at their own terminal
    // and the alternative is `dorkos config edit` with no policy at all
    // (`config-write.ts` argues it in full). It is wrong for every surface in
    // this server, because a request is not a person — that distinction is the
    // whole subject of DOR-467 and DOR-505. Handing it to an HTTP route would
    // silently reinstate both defects while every other check here stayed green.
    //
    // Matched as a bare identifier rather than a call, because it is a constant
    // that gets PASSED rather than invoked. Same textual floor as everything
    // else here: it catches the honest import, not a rebinding.
    what: "hands the guarded step the CLI's clear-both-bars authority, which is only true of a person at their own terminal",
    call: 'LOCAL_OPERATOR_AUTHORITY',
    allowed: {
      'services/core/operator/config-write.ts': 'the definition itself',
    },
  },
  {
    what: 'removes an installed package from disk, which cannot be undone',
    call: 'uninstallFlow.uninstall(',
    allowed: {
      'routes/marketplace/package-actions.ts':
        'the cockpit + CLI REST route — runs the tier gate via authorizeCapability first (DOR-467)',
      'services/marketplace-mcp/tool-uninstall.ts':
        'the marketplace.uninstall capability handler — reached only through registry.invoke, which gates',
      'services/marketplace/installer/update.ts':
        'the first half of an in-place update (uninstall then install); its callers are gated, not this',
    },
  },
  {
    what: 'points this install at a package feed it will fetch and run code from',
    call: 'sourceManager.add(',
    allowed: {
      'routes/marketplace/sources.ts':
        'the cockpit + CLI REST route — refuses any caller the agent bar (resolveDecisionAuthority) turns away, with no approval that could unlock it (DOR-502). Deliberately NOT the cookie bar: `dorkos marketplace add` is a terminal verb whose only credential is an API key, so demanding a cookie is a lockout (source-write-policy.ts)',
      'services/marketplace-mcp/personal-marketplace.ts':
        'the boot-time bootstrap of the local personal marketplace; no request reaches it and the source it registers is always a file:// URL under this dork home',
    },
  },
  {
    what: 'drops a package feed, silently taking away every package it served',
    call: 'sourceManager.remove(',
    allowed: {
      'routes/marketplace/sources.ts':
        'the cockpit + CLI REST route — refuses any caller the agent bar (resolveDecisionAuthority) turns away (DOR-502); see the add entry above for why the cookie bar is not copied here',
    },
  },
  {
    what: 'disables a package feed, which takes away every package it served just as removing it does — browse aggregates from ENABLED sources only',
    // Listed with an EMPTY allowlist, which is the only entry here that has one,
    // so say why. `MarketplaceSourceManager` has three mutators; DOR-502 gated the
    // two that had routes and left this one with no production caller at all. That
    // is the moment to list it, not later: the cockpit already RENDERS each
    // source's enabled state and the CLI already prints it, with nothing anywhere
    // that can flip it after the source is created, so a `PATCH /sources/:name`
    // toggle is the obvious next route on this router. Without this entry that
    // route would arrive ungated AND invisible to this scan — the exact "a scan
    // cannot fail for an effect nobody added" hole the module TSDoc above warns
    // about. With it, the route turns this red until its author gates it and
    // writes down why it is safe.
    call: 'sourceManager.setEnabled(',
    allowed: {},
  },
  ...IDENTITY_PROTECTED_EFFECTS,
  {
    what: 'runs the tier gate for a caller that performs the effect itself, instead of via registry.invoke',
    call: 'authorizeCapability(',
    allowed: {
      'routes/marketplace/context.ts':
        'the legacy marketplace mutation routes, which own a response contract the cockpit and CLI depend on; their shared `authorize` helper',
      'services/core/capabilities/tier-enforcement.ts': 'the definition itself',
    },
  },
  {
    what: 'decides a permission tier, and is therefore the whole gate',
    call: 'enforceCapabilityTier(',
    allowed: {
      // When DOR-4868 removes this helper, the registry.ts entry must return and
      // registry.ts must call enforceCapabilityTier directly again.
      'services/core/capabilities/package-review/continuation.ts':
        'the registry invoke gate, extracted for DOR-4868; ordinary requests call enforceCapabilityTier, and only a same-session/input one-shot grant with the exact content token can continue (DOR-467)',
      'routes/shapes.ts':
        'POST /api/shapes/:name/applications, which owns its own effect and has no capability twin — shapes is not a registry domain, and minting one purely so authorizeCapability had something to look up would add an agent-invocable path to the effect being closed (DOR-625)',
      'services/core/capabilities/tier-enforcement.ts':
        'the definition itself, plus authorizeCapability next to it',
    },
  },
  {
    what: 'records the YES that lets a destructive action through, which is the whole gate',
    call: 'approvals.grant(',
    allowed: {
      'routes/approvals.ts':
        'the cockpit route a person answers on — runs the agent bar, the requester bar, and under login the cookie bar, so an API key cannot answer for a person (DOR-474)',
    },
  },
  {
    what: 'records a NO, which buries the card a person would otherwise have answered',
    call: 'approvals.deny(',
    allowed: {
      'routes/approvals.ts': 'the same route, guarded the same way — see the grant entry above',
      'services/canvas/doc-channel/route-controls/controls.ts':
        'a person allowing or turning off a document route from its controls (DOR-2665): the service will not run without a decision only route-controls/person-decision.ts mints, after the same agent, requester and cookie bars; it answers agent requests still waiting on that route, so those agents hear back',
    },
  },
  {
    what: "records a person's own YES already granted, with no card in between, which is a whole approval in one call",
    call: 'approvals.recordOwnAnswer(',
    allowed: {
      'services/canvas/doc-channel/route-controls/controls.ts':
        'a person allowing a document route from its controls (DOR-2665): the service will not run without a decision only route-controls/person-decision.ts mints, after the same agent, requester and cookie bars, and the yes is bound to the exact hash the person reviewed',
    },
  },
  {
    what: "writes a Shape's schedules into the operator's own skills root, rewrites the active-Shape config, turns extensions on and off, and deletes the schedules an earlier version of that Shape left behind. NOT the permission mode: a manifest's bypassPermissions is clamped to acceptEdits (DOR-607) and the row parks at pending_approval on first sighting (DOR-1486)",
    call: 'applyShape(',
    allowed: {
      'routes/shapes.ts':
        'the cockpit REST route — runs the tier gate first, and it is the ONLY entry point an agent can reach (DOR-625)',
      'startup/marketplace.ts':
        'the marketplace update hook: re-applies the ACTIVE Shape in place after an update replaced it. The name is read from config, never from a caller, and reaching it at all requires already having cleared the install gate',
      'services/shapes/apply-shape.ts': 'the definition itself',
    },
  },
  {
    // DOR-2086. The marker that lets one Cloud command open, close, rotate or
    // revoke managed remote access. `cloud-authority.ts` explains why one
    // watched token is exhaustive for it: the class is not exported.
    what: 'mints the marker that lets a Cloud command act on managed remote access',
    call: 'mintCloudAuthority(',
    allowed: {
      'services/core/capabilities/cloud-authority.ts': 'the definition itself',
      'services/core/remote/command-dispatcher.ts':
        'the command dispatcher, its only caller: it mints once per command read from the instance-authenticated stream, under the link context the stream was opened with, only after the command is journaled; the mint itself refuses a stale link, a non-authorizing kind, a missing lease and an absent enrolment, and `inbox_pending` never reaches it',
    },
  },
  {
    // DOR-2086. Opening managed forwarding publishes this computer at a Cloud
    // address. `TunnelManager.startManaged` is the door: it queues the open
    // behind the person's own tunnel and hands it to `ManagedForwarding`, which
    // runs `canExpose()` and the edge-proof check itself, so this pins who may
    // ASK. The two entries after the next pin the layer beneath it.
    what: 'opens managed forwarding, publishing this computer at the address Cloud issued',
    call: 'tunnelManager.startManaged(',
    allowed: {
      'services/core/remote/command-dispatcher.ts':
        'a Cloud `open` command, or the listener switch of a confirmed `rotate`, holding a `CloudAuthority` for that verb that it re-checks with `isStillValid()` immediately before the call; never from a request',
    },
  },
  {
    // DOR-2086. Changing which hostnames an open managed session serves. It can
    // only ever serve hostnames the open credential allows, but adding one
    // publishes this computer at another address, so who may ask is pinned.
    // DOR-4693. Reopens the agent's own Agent browser window after a sign-in. Only the handover
    // may, after it checks the chat was not stopped or taken and no handoff or sign-in is open.
    what: "reopens an agent's own Agent browser window on a chat, after a person's sign-in",
    call: 'reopenAgentWindow(',
    allowed: {
      'services/session/local-browser/handover.ts':
        'restoreAfterSignIn: only for the chat the sign-in closed, at the page DorkOS read, and never when that chat was stopped or taken, or a handoff or another sign-in is open',
      'services/session/local-browser/handoff-guards/agent-window-restore.ts':
        'the definition itself; it reopens only what its caller hands it, and skips a browser that was opened again meanwhile',
    },
  },
  {
    what: 'changes which Cloud-issued hostnames managed forwarding serves',
    call: 'tunnelManager.applyHosts(',
    // No caller, on purpose: a host change rides `startManaged`, which diffs
    // the host set of an open session itself. A caller added later has to be
    // listed here with the gate it runs.
    allowed: {},
  },
  {
    // DOR-2086. The layer beneath `tunnelManager.startManaged(`. Reached around
    // `TunnelManager`, an open skips the queue that keeps it from overlapping
    // the person's own tunnel, so only `TunnelManager` may call it.
    what: "opens managed forwarding beneath the queue that keeps it apart from the person's own tunnel",
    call: 'managedForwarding.open(',
    allowed: {
      'services/core/tunnel-manager.ts':
        '`startManaged`, inside the queue every open of either kind runs through, with the close count read when the open was asked for',
    },
  },
  {
    what: "changes managed forwarding's hostnames beneath the queue",
    call: 'managedForwarding.applyHosts(',
    allowed: {
      'services/core/tunnel-manager.ts': '`applyHosts`, inside the same queue as every open',
    },
  },
  {
    // A second `ManagedForwarding` would be a managed session `TunnelManager`
    // cannot see, so nothing would keep it apart from the person's own tunnel.
    what: 'builds another managed forwarding session holder',
    call: 'new ManagedForwarding(',
    allowed: {
      'services/core/tunnel-manager.ts': 'the one holder, owned by the `tunnelManager` singleton',
    },
  },
  {
    // Likewise a second `TunnelManager`: its own managed session and its own
    // queue, invisible to the one every route and shutdown path reads.
    what: 'builds another tunnel manager, with its own remote access the app cannot see',
    call: 'new TunnelManager(',
    allowed: {
      'services/core/tunnel-manager.ts': 'the module singleton, `tunnelManager`',
    },
  },
  {
    // DOR-2086. Storing a managed credential's two one-time secrets.
    what: 'stores a managed tunnel credential and its edge proof secret',
    call: 'remoteCredentials.put(',
    allowed: {
      'services/core/remote/managed-remote-coordinator.ts':
        'the enrolment ceremony a person started on this computer: stores what Cloud issued only after a person approved on Cloud and only while the captured link and setup are still current, reached through `startEnrolment(` (pinned below to the setup route and its cookie, trusted-caller, local-caller and login bars). The references reach config only after Cloud confirmed the store',
      'services/core/remote/command-dispatcher.ts':
        'a Cloud `rotate` command, holding a `CloudAuthority` for `rotate` it re-checks immediately before; the replacement is stored under its own new id, and its references reach config only after Cloud confirmed it',
    },
  },
  {
    // DOR-2086. Forgetting one. Only ever narrows reach.
    what: 'forgets a managed tunnel credential and its edge proof secret',
    call: 'remoteCredentials.delete(',
    allowed: {
      'services/core/remote/managed-remote-coordinator.ts':
        'local withdrawal (`POST /api/remote-access/withdraw`, served by the capability mount behind `callerBar: "front-door"`, which runs the same cookie, trusted-caller, connection and front-door bars (`refuseRemoteAccessChange` in lib/http/front-door-bar.ts) but never the login bar) and the unlink step the server runs itself, and a setup that went stale or was not confirmed forgetting what it stored: forgetting narrows only',
      'services/core/remote/command-dispatcher.ts':
        'a Cloud `revoke` command, the replaced credential after a confirmed `rotate`, or a replacement that was not confirmed, each holding a `CloudAuthority`; forgetting narrows only',
    },
  },
  {
    // DOR-2086. Reading the managed credential's secrets, just before
    // forwarding. Not a mutation, but it hands out the tunnel value and the
    // edge secret, so who may ask is pinned like the writes.
    what: 'reads the managed tunnel credential and its edge proof secret out of the encrypted store',
    call: 'remoteCredentials.resolve(',
    allowed: {
      'services/core/remote/command-dispatcher.ts':
        'a Cloud `open` or `rotate` switch, holding a `CloudAuthority` it re-checks immediately before, resolving the secrets it hands to `tunnelManager.startManaged(` and nothing else',
    },
  },
  {
    // DOR-2086. A second store over the same secrets would be a door this scan
    // could not see, so constructing one is watched too.
    what: 'builds another handle on the managed credential store',
    call: 'new RemoteCredentials(',
    allowed: {
      'services/core/remote/remote-credentials.ts': 'the module singleton, `remoteCredentials`',
    },
  },
  {
    // DOR-2086. The writer of `cloud.remote`: mode, enrolment and credential
    // references. The general config door refuses the block outright
    // (`USE_REMOTE_ACCESS_API`), so this is the only way in.
    what: 'writes the managed remote access record: the selected mode, the enrolment a person approved, and the credential references',
    call: 'updateRemoteState(',
    allowed: {
      'services/core/remote/remote-state.ts': 'the definition itself',
      'services/core/remote/managed-remote-coordinator.ts':
        'a person selecting a mode (`selectMode(`) or finishing enrolment (`startEnrolment(`) on this computer, both pinned below to the setup route and its cookie, trusted-caller and local-caller bars, with a real login for anything managed; withdrawal (`POST /api/remote-access/withdraw`, served by the capability mount behind `callerBar: "front-door"`, which runs the same cookie, trusted-caller, connection and front-door bars (`refuseRemoteAccessChange` in lib/http/front-door-bar.ts) but never the login bar, so it works with login or Cloud down; and the unlink step the server runs itself): mode off, enrolment and references cleared; and narrowing an enrolment recorded under another link (`withdrawnRemoteState`), which only narrows',
      'services/core/remote/command-dispatcher.ts':
        'a Cloud `rotate` or `revoke` command recording the credential it switched to or forgot, holding a `CloudAuthority` it re-checks immediately before; it writes only the credential fields, never the mode or the enrolment',
    },
  },
  {
    // DOR-2086 S5. Reconnecting Cloud's command stream at boot: once it runs,
    // Cloud's `open` commands can publish this computer (each still behind its
    // own `CloudAuthority` and `canExpose()`). Boot is the one automatic door,
    // and the boot rule decides whether it may.
    what: "reconnects DorkOS Cloud's command stream at boot, through which Cloud may later open managed access",
    call: 'managedRemoteCommands.boot(',
    allowed: {
      'index.ts':
        "the server's own start, with the boot rule's answer (`currentRemoteBootPlan`: an explicit TUNNEL_ENABLED holds it down, a saved managed choice under an active enrolment lets it reconnect); the stream still checks the flag, availability, the enrolment under the current link, a stored credential and `canExpose()` before connecting, and opens nothing itself",
    },
  },
  {
    // A second command service would be a second stream and dispatcher the
    // shutdown and withdrawal paths never stop.
    what: "builds another holder of DorkOS Cloud's command stream",
    call: 'new ManagedCommandService(',
    allowed: {
      'services/core/remote/managed-command-service.ts':
        'the module singleton, `managedRemoteCommands`',
    },
  },
  {
    // DOR-2086 S5. Opening the person's own tunnel with nobody asking, at boot.
    what: "opens the person's own ngrok tunnel at boot, publishing this computer",
    call: 'autostartOwnTunnel(',
    allowed: {
      'services/core/remote/remote-boot.ts':
        'the definition itself: it opens only when the boot rule says so and `canExpose()` allows it',
      'startup/steps/after-listen.ts':
        "the server's own start, with the boot rule's answer (`currentRemoteBootPlan`), never from a request. Moved out of index.ts unchanged",
    },
  },
  {
    // DOR-2086 S5. Who hears every managed request the session gate admitted.
    // It reads nothing secret (the ingress already stripped the edge proof), but
    // it drives the idle close, so a second listener is not allowed in silently.
    what: 'hears every managed request the session gate admitted, which drives the activity count and the idle close',
    call: 'setManagedAdmissionListener(',
    allowed: {
      'services/core/remote/ingress-mark.ts': 'the definition itself',
      'services/core/remote/managed-command-service.ts':
        'the one activity window, `managedActivity`, which only counts and closes managed access gently when idle; closing only narrows',
    },
  },
  {
    // DOR-2086. Starting managed setup: it asks Cloud for an enrolment request
    // and, once a person approves it there, stores a credential and selects
    // managed mode. A person's, at this computer, so its one caller is pinned.
    what: 'starts DorkOS remote access setup, which ends in a stored credential and managed mode once a person approves on Cloud',
    call: 'startEnrolment(',
    allowed: {
      'services/core/remote/managed-remote-coordinator.ts': 'the definition itself',
      'services/core/remote/doors/remote-access-action-capabilities.ts':
        '`remote-access.start_setup` on `POST /api/remote-access/enrolment` (DOR-4978), behind the front-door bar the mount runs first (the cookie bar under login, the trusted-caller bar, the local-caller bar, `refuseFrontDoorChange`), then `canExpose`, then "Confirm it\'s you"',
    },
  },
  {
    // DOR-2086. Choosing managed mode is a person's choice of who can reach
    // this computer; choosing off or byo closes managed access.
    what: "records the remote access mode a person chose, closing the other kind's listeners",
    call: 'selectMode(',
    allowed: {
      'services/core/remote/managed-remote-coordinator.ts': 'the definition itself',
      'services/core/remote/doors/remote-access-action-capabilities.ts':
        '`remote-access.select_mode` on `POST /api/remote-access/mode` (DOR-4978), behind the front-door bar the mount runs first, then `canExpose` for `managed` and "Confirm it\'s you" for anything but `off`',
    },
  },
  {
    what: 'mints the marker that skips the tier gate entirely',
    // Since DOR-474 a marker also requires a session cookie whenever login is on,
    // because the two-step path it stands in for (ask, then grant) requires one.
    // Two entries left this list for that reason rather than because they became
    // ungated: the package-source routes and the task write routes wanted the AGENT
    // bar, not this marker, and now read `resolveDecisionAuthority` directly. Their
    // effects are still watched below (`sourceManager.add(`, `createTask(`, and the
    // rest), so dropping them here narrows what this token means without narrowing
    // what the scan covers.
    call: 'trustedCaller(',
    allowed: {
      'routes/marketplace/context.ts':
        'a person clicking Install or Uninstall in their own cockpit: the tier gate and the batch-update check every marketplace route group shares',
      'routes/marketplace/package-actions.ts':
        'a person clicking Install in their own cockpit: their approval of what the package runs is recorded with the install',
      'routes/marketplace/updates.ts':
        'a person applying the updates they were shown in their own cockpit, which asks no second time',
      'routes/marketplace/dev-links.ts':
        'a person unlinking a dev link (the same bar as deciding an approval card), and recording that a link the gate let through was made by the person rather than on an agent card',
      'routes/marketplace/held-back.ts':
        'a person deciding a held-back package in their own terminal or app, the same bar as deciding an approval card (`routes/approvals.ts`)',
      'routes/agents.ts':
        'a person creating an agent from a template or a marketplace package in their own app (DOR-2325). It does not skip a gate: a person is SHOWN what a template brings (409 `needs_review`) and creates it with the hash they saw, and a package is held to the preview they saw. Everyone else gets an approval card for a template and is refused a package',
      'routes/workspaces.ts':
        'a person making a workspace over HTTP (DOR-2335). It does not skip a gate: a person is SHOWN what a new workspace brings (409 `needs_review`) and makes it with the review hash they saw; everyone else gets an approval card',
      'routes/session-workspace-caller.ts':
        'a turn that names a workspaceKey (DOR-2335): a person is shown a new workspace, never let through unseen (one that needs review is skipped and the turn runs where it would have); everyone else gets a remembered card',
      'routes/config-write-authority.ts': 'a person changing their own settings in Settings',
      'routes/shapes.ts':
        'a person clicking a Shape in their own cockpit — applying one writes files, rewrites config and creates and deletes scheduled work, so an agent is asked first (DOR-625)',
      'lib/http/person-bar.ts':
        "the one person bar every WRITE on the extensions router runs, the hand routes and the capability mount (`http.callerBar: 'person'`, DOR-4978) alike — approving an extension to run its code inside DorkOS (DOR-516) and, since DOR-1507, turning one on or off. Gated: both bars from `PATCH /api/config` for an operator-only setting, in the same order — the cookie bar under login, then this one — because every leaf those four routes write (`extensions.approvedToRun`, `extensions.enabled`, `extensions.disabled`) IS operator-only, plus a trusted-`Origin` bar the config route does not need because these routes are reachable by a plain cross-site POST. It is ONE module rather than a copy per route file precisely so a fifth write route cannot arrive with two of the three bars",
      'routes/runtimes.ts':
        "two person bars on this router, each for a person in their own app. (1) `POST /claude-code/accounts/:id/probe`: checking an idle Claude account's usage (DOR-2381). Gated: the cookie bar under login, then this one, because the route starts the Claude binary in a registered account's folder; agents check usage with the `accounts_probe` MCP tool, which runs through the tool gate at the act tier. (2) `POST /claude-code/accounts/found/dismiss`: hiding a found Claude account folder, which writes the operator-only `runtimes.claudeCode.dismissedFolders`, so it runs both bars from `PATCH /api/config` for such a leaf, in the same order: the cookie bar under login, then this one. It writes only that fixed leaf (see its `configManager.setDot(` entry) and takes a JSON body, so a plain cross-site form POST cannot reach the write (it is refused at parsing)",
      'routes/tunnel.ts':
        'a person turning Remote Access on in their own cockpit, which publishes this machine and writes `tunnel.enabled` (DOR-1738). Gated: both bars from `PATCH /api/config` for an operator-only setting, in the same order — the cookie bar under login, then this one — because `tunnel.*` IS operator-only in config-write-policy and this route writes the flag straight through `configManager`, around the door that enforces that. `DELETE /api/tunnel` deliberately runs neither bar and reaches no effect on this list: stopping only ever narrows exposure, and gating it stranded a running tunnel once already (DOR-574)',
      'lib/http/front-door-bar.ts':
        "a person starting DorkOS remote access setup, choosing a remote access mode or withdrawing it on this computer (DOR-2086), the one bar the capability mount runs for them (`http.callerBar: 'front-door'`, DOR-4978). Gated: the cookie bar under login, then this one, then the at-this-computer-or-encrypted check, then `refuseFrontDoorChange`; `canExpose` for anything managed stays in the setup capabilities. Withdrawal runs these bars but never `canExpose`, so it works with login or Cloud down; `remote-access.close` runs no bar on purpose: it only narrows",
      'routes/lan-access.ts':
        'a person turning on "Let devices on my network in", which opens this computer to its network and writes `server.lanAccess` (DOR-2930). Gated like `routes/tunnel.ts`: the cookie bar under login, then this one, because `server.lanAccess` IS operator-only and this route writes it around the door that enforces that, then the environment bar and `canExpose`. Turning it off runs no bar: it only narrows',
      'services/core/capabilities/trusted-caller.ts': 'the definition itself',
    },
  },
  {
    what: 'sets how much a scheduled task may do unattended, and whether it is approved to run',
    call: 'createTask(',
    allowed: {
      'services/tasks/lifecycle/create-task.ts':
        'the ONE create sequence, shared by `POST /api/tasks` and by `tasks_create` on both MCP servers since DOR-1568 — on its parse-failure FALLBACK branch only, the happy path being upsertFromFile below. Both doors refuse operator-only task fields before reaching it, and it parks the task at pending_approval for any caller that did not clear the agent bar (DOR-504). Deliberately NOT the DOR-474 cookie bar: `dorkos task create` presents an API key, so a cookie demand would park every task the operator schedules while telling them it was created',
      'services/shapes/shape-schedule-service.ts':
        'applies a Shape package that DECLARES a schedule; the mode comes from installed content, not from the caller, and is NOT covered by the DOR-504 policy (see task-write-policy.ts)',
      'services/tasks/task-store.ts': 'the definition itself',
    },
  },
  {
    what: "writes a task's permission mode and status from a SKILL.md file on disk, which is the primary create path",
    call: 'upsertFromFile(',
    allowed: {
      'services/tasks/lifecycle/create-task.ts':
        'the shared create sequence, on its HAPPY path — this is how a created task normally reaches the DB, not createTask above (DOR-504); same agent bar as createTask',
      'services/tasks/task-file-watcher.ts':
        'syncs a file a person (or anything that can write a project file) edited on disk; the frontmatter path is deliberately NOT covered by the DOR-504 policy (see task-write-policy.ts)',
      'services/tasks/task-reconciler.ts': 'the periodic resync of the same files',
      'services/tasks/execution/misplaced-mode.ts':
        'the pre-dispatch misplaced-file guard (DOR-3840), only with source: discovery and problem: MISPLACED_SCHEDULE_PERMISSIONS; FileSyncGates parks the row instead of approving it. Timer runs are refused, and the person-only manual path returns Accept edits for that one run, never the misplaced value or a new approval',
      'services/shapes/shape-schedule-service.ts':
        'applies a Shape package that DECLARES a schedule; the mode comes from installed content, not from the caller, and is NOT covered by the DOR-504 policy',
      'services/tasks/legacy-migration.ts':
        'the boot migration (DOR-1486), on ONE branch: a legacy file it could not read, which it leaves on disk and reports as a parked row so the person is told about it. Gated by the strongest gate there is — the call passes `source: discovery`, which cannot arm anything (`resolveFileArmStatus`), and the definition it hands over carries no cron and `enabled: false`, so even an approval produces a schedule with no timer. Every file the migration CAN read goes nowhere near this call: it is rewritten on disk and its row is moved by `rekeyMigratedFile`, which writes a path and a grant and never a permission mode. Deleted with the module at its sunset',
      'services/tasks/sync/task-file-sync.ts':
        'the definition itself, moved out of task-store.ts (DOR-2329)',
      'services/tasks/sync/project-only-schedules.ts':
        "one project's copy of a global `scope: project` schedule (DOR-3376). Called only from task-file-watcher.ts and task-reconciler.ts above, with their own `source: discovery` options, so every copy passes the same FileSyncGates arm verdict and permission clamp: a new copy is inserted switched off and parked at pending_approval, and a copy whose shared file changed parks again. It adds `projectOnly: true`, which only narrows what the row may do (its switch and timing stay on the row; the shared file is never written for it)",
    },
  },
  {
    what: "changes a scheduled task's permission mode or approval status",
    call: 'updateTask(',
    allowed: {
      'services/shapes/shape-schedule-service.ts':
        "one write after the raw create fallback only: `updateTask(schedule.id, { status: 'pending_approval' })` parks that newly created row before registration (DOR-3861). It changes nothing else, grants no mode and cannot arm a schedule; this entry does not cover any other updateTask write",
      'routes/tasks-update-http.ts':
        'the cockpit REST route `PATCH /api/tasks/:id`, moved out of routes/tasks.ts with its bars (DOR-4355) — refuses operator-only task fields unless the caller clears the agent bar (DOR-504); see the createTask entry for why the DOR-474 cookie bar stops short of here. An edit that puts a task on credits, or changes one already on them, is also held for the owner to confirm',
      'routes/task-route-answers.ts':
        '`writeTaskRow`, the PATCH row write moved out of `routes/tasks.ts` (DOR-3969): its only caller is the PATCH handler in `routes/tasks-update-http.ts` (DOR-4355), after the operator-only refusal and the file step have run, so it writes exactly the row the route wrote before, plus the declared-reader record (anyone turns it on, only a person off)',
      'services/tasks/lifecycle/create-task.ts':
        'the shared create sequence, which parks a proposal and lifts the permission clamp for a trusted caller only — reached through a door that already refused operator-only fields (DOR-1568)',
      'services/tasks/agent-tools/task-tools.ts':
        'the tasks_update handler shared by both MCP servers — refuses operator-only fields unconditionally (DOR-504) unless `tasks.agentModeControl` is on, when the mode and the approval are decided as `tasks.set_mode` / `tasks.approve` by the tool gate and again before the write (DOR-3703)',
      'services/tasks/agent-mode/agent-mode-record.ts':
        "two writes (DOR-3703). `armAgentApproval` arms a waiting schedule — status 'active', with the mode the approval names, possibly looser than the current one — only for a grant `settleAgentModeCall` made from the tool gate's own note for `tasks.approve` (Allowed by that action's own setting, or a person's yes on its card; self-, chain- and unreadable-lineage approvals refused before), after the snapshot check finds the task, its SKILL file and its last editor unchanged, the audit row is stored, and inside one transaction that re-checks the snapshot. The parks (`reparkIfAgentApprovalBroken`, and at dispatch a mode an agent set above Don't ask on content no person approved) only ever take running away",
      'services/tasks/agent-mode/agent-mode-undo.ts':
        "a person's Undo of a mode an agent set (DOR-3703): reached only through `routes/task-mode-undo.ts`, which refuses any caller that does not clear the agent bar, and it only writes back the mode the agent's own recorded change replaced, while the task still runs at the agent's mode. The same path undoes an agent's change the person could not be told about (condition 4), and parks the task when even that fails: it only takes power away",
      'services/tasks/agent-mode/file-cap/file-cap-person.ts':
        "a person's Approve file on a capped SKILL file (DOR-3703, M4): reached only through `routes/task-file-approve.ts`, which refuses any caller that does not clear the agent bar and refuses the network, and it writes only `prompt`, set to the exact file body whose hash the person's diff showed: never a mode or a status",
      'services/tasks/agent-tools/task-tool-file-cap.ts':
        "the task's own agent lifting its file cap (DOR-3703, M4): runs only after `mayAttestFile` passes every same-agent condition (own agent and proposer, a home-vouched chat, an unmarked turn, not a scheduled run), and it writes only `prompt`, set to the body it just attested from the same read its diff came from (M-D): never a mode or a status",
      'services/tasks/agent-tools/task-tool-mode.ts':
        'parks a schedule at pending_approval after an agent edit when its agent-set mode above Don’t ask has no person approval of the current content (DOR-3703, the run rule): it only ever takes running away, never grants a mode or an approval',
      'services/tasks/agent-tools/task-tool-narrow-bypass.ts':
        "one write (DOR-4315 PR 2, Security's ruling of Nov 18): `permissionMode: 'dontAsk'`, with the agent's pinned allow list, on a task that is `active` at a mode that runs every command without asking, so it only narrows. Gated by `settleToolModeCall` (`tasks.set_mode`) and `settleAllowListCall` (its own chat, own task, unmarked, not a scheduled run, a level that runs any command unasked, Claude Code, exact pinned entries); both audited first; the SKILL file is written only while `agentModeSnapshotOf` still matches, and the row inside one transaction that re-checks the mode, status, work, agent and last editor. Never sets a status, an approval or any other mode",
      'services/tasks/task-store.ts': 'the definition itself',
    },
  },
  // Grant and level writers behind the person's own doors (DOR-4355 M3): each door holds a
  // raise for the owner's confirmation, or names here why it does not need to.
  {
    what: 'changes the permission preset, which can raise what every agent may do',
    call: 'setPreset(',
    allowed: {
      'services/core/permissions/doors/permission-write-capabilities.ts':
        "`permissions.set_preset` (`PUT /api/permissions/preset`), behind the decision-authority bar: a raise waits for the owner to confirm it's them, judged by effect and refused (412) if permissions changed meanwhile (DOR-4355, DOR-4978); a raise from the network is refused",
      'services/core/permissions/permission-service.ts': 'the definition itself',
    },
  },
  {
    what: "changes everyone's permission defaults, which can raise what agents may do",
    call: 'setDefaults(',
    allowed: {
      'services/core/permissions/doors/permission-write-capabilities.ts':
        "`permissions.set_defaults` (`PATCH /api/permissions/defaults`), behind the decision-authority bar: a raise waits for the owner to confirm it's them (DOR-4355, DOR-4978); a raise from the network is refused",
      'services/core/permissions/permission-capabilities.ts':
        "an agent's own permission change, decided by the tool gate as a card a person answers",
      'services/core/permissions/permission-service.ts': 'the definition itself',
    },
  },
  {
    what: "changes one agent's permissions, which can raise what it may do",
    call: 'setAgent(',
    allowed: {
      'routes/permissions.ts':
        "`PATCH /api/agents/:agentId/permissions`: a raise waits for the owner to confirm it's them (DOR-4355); a raise from the network is refused",
      'routes/approvals.ts':
        'Always allow on a card writes the standing rule; that answer is held in DOR-3648 (remote approval step-up), which merges first or in the same release',
      'services/core/permissions/permission-capabilities.ts':
        "an agent's own permission change, decided by the tool gate as a card a person answers",
      'services/core/permissions/permission-service.ts': 'the definition itself',
    },
  },
  {
    what: 'turns an extension on, so its code may load again',
    call: 'extensionManager.enable(',
    allowed: {
      'services/extensions/http-capabilities/extension-switch-capabilities.ts':
        "`extensions.enable_extension` (`PUT /api/extensions/:id/enabled`): waits for the owner to confirm it's them (DOR-4355)",
      'services/marketplace/flows/install-plugin.ts':
        "the install flow; the person's install request is held at `POST /api/marketplace/packages/:name/install` (DOR-4355), an agent's asks on a card",
      'services/shapes/apply-shape.ts':
        "applying a Shape; the person's apply is held at `POST /api/shapes/:name/applications` (DOR-4355), an agent's asks on a card",
    },
  },
  {
    what: "approves an extension's code to run in the server",
    call: 'approveToRun(',
    allowed: {
      'services/extensions/http-capabilities/extension-approve-capabilities.ts':
        '`PUT /api/extensions/{id}/run-approval`: a person\'s yes, held for "Confirm it\'s you" (DOR-3648)',
      'services/extensions/groups/extension-approval-set.ts':
        '`POST /api/extensions/approve-set`: held in DOR-3648, which merges first or in the same release',
      'services/extensions/extension-manager.ts': 'the definition itself',
    },
  },
  {
    what: 'creates a chat route, which decides what an outside chat may make an agent do',
    call: 'bindingStore.create(',
    allowed: {
      'services/relay/chat-routes/chat-route-writes.ts':
        "`POST /api/relay/bindings` and `binding_create` refuse a route that widens; `POST /api/relay/bindings/widenings` waits for the owner to confirm it's them (A1 ruling R6)",
      'routes/unclaimed-chats.ts':
        "`POST /api/relay/unclaimed-chats/:id/binding`: a claim that starts looser than the default mode waits for the owner to confirm it's them (DOR-4355)",
    },
  },
  {
    what: 'points a chat route at another agent',
    call: 'moveToAgent(',
    allowed: {
      'services/relay/chat-routes/chat-route-writes.ts':
        "only `POST /api/relay/bindings/widenings` moves a route, and a move always waits for the owner to confirm it's them (A1 ruling R6)",
      'services/relay/binding-store.ts': 'the definition itself',
    },
  },
  {
    what: "sets what teammates' turns in a space may cost each month",
    call: '.setLimit(',
    allowed: {
      'routes/community-teammate-spend.ts':
        "`PUT /api/community-connections/:ref/teammate-spend`: raising or removing the limit waits for the owner to confirm it's them (DOR-4355)",
    },
  },
  {
    // Watched from DOR-1611, when a roster write stopped being operator-only.
    // Until then `requireOperator` was the whole story and there was nothing to
    // route around; now an agent the person armed can edit a roster, and every
    // rule that makes that safe — the owner is never removable by an agent, a
    // room holding two agents holds her too, a bridged room takes no second
    // agent, a system room keeps its owner — lives in `RoomService.addMember`
    // and `RoomService.removeMember` rather than in the store beneath them.
    //
    // So the effect to watch is the UNGUARDED write, one layer down. A second
    // caller reaching `RoomRoster` directly would assemble the room shape those
    // rules exist to forbid while every capability-level test stayed green,
    // which is this file's whole defect class.
    what: 'puts somebody in a room, beneath every rule about who may be in one together',
    call: 'roster.add(',
    allowed: {
      // Was `room-service.ts` until DOR-1697 split that file. The guards did not
      // move — `addMemberTo` still runs every one of them directly above this
      // line — only the file they live in did.
      'services/rooms/manage/room-membership.ts':
        'the roster verbs, and the module that carries the guards: `requireRosterWriteAllowed`, the three-way rule and the bridged-room refusal all run above this line',
      'services/rooms/manage/room-bridge-lifecycle.ts':
        "the agent swap in `rebridge`, operator-gated at the top of that method and seeding the new agent's mode atomically in this call (chats-as-channels §3.5, A3.6b)",
    },
  },
  {
    what: 'takes somebody out of a room, beneath the rules about who may take whom',
    call: 'roster.remove(',
    allowed: {
      // Same split as `roster.add(` above, and the same guards in the same order.
      'services/rooms/manage/room-membership.ts':
        "the roster verbs, and the module that carries the guards: an agent may never remove the person, a system room keeps its owner, and the removed member's fallback seat and held turns are cleared with them",
      'services/rooms/manage/room-bridge-lifecycle.ts':
        'the agent swap in `rebridge`, operator-gated at the top of that method — the old agent leaves so exactly one agent is ever bound to a chat (D-6 Q3)',
    },
  },
  {
    // Watched from DOR-2328. A schedule that leaves its runtime, model or effort
    // unset follows its agent, so a write of those three moves work a person
    // approved. Every door below refuses them from an agent or asks a person.
    // operator-tool-handlers: `update_agent` refuses runtime, model, effort and account outright, and
    // `update_agent_boundaries` writes only the NOPE fields. agent-execution-tool:
    // `update_agent_execution` is tier `destructive`, so a person approved the call; an account is
    // written only with a person behind it, after the shared filter ran again (DOR-3591).
    what: "writes an agent's manifest, including the runtime, model and effort its schedules follow",
    call: 'updateAgentManifest(',
    allowed: {
      'routes/agents.ts':
        '`PATCH /api/agents/current`, mounted behind `refuseAgentExecutionWrites`, which refuses the three from a caller that has not cleared the agent bar',
      'services/core/operator/operator-tool-handlers.ts': 'refuses the four; NOPE fields only',
      'services/core/operator/agent-execution/agent-execution-tool.ts': 'a person said yes',
      'services/core/operator/agent-updater.ts': 'the definition itself',
      'routes/onboarding.ts':
        "`POST /api/onboarding/first-run` writes DorkBot's `runtime` and nothing else, to the runtime the person picked on the Welcome screen or back to the one before it, after the loopback and refuseUnlessAccountOwner bars, which refuse an agent in every posture (spec `one-minute-onboarding` §4.1)",
    },
  },
  // `meshCore.update(` and its spellings. A mesh handle is named `mesh` or
  // `meshCore` across the server, and a non-null or optional receiver is still
  // the same write, so each spelling is its own entry: the scan matches text.
  {
    what: "writes any agent's manifest by id, runtime, model and effort included",
    call: 'meshCore.update(',
    allowed: {
      'routes/mesh-agent-patch-http.ts':
        '`PATCH /api/mesh/agents/:id`, moved out of routes/mesh.ts (DOR-4355) and still mounted behind `refuseAgentExecutionWrites` (DOR-2328), refusing permission fields by name (spec `agent-permissions` D10); putting an agent on credits is also held for the owner to confirm',
    },
  },
  {
    what: "writes any agent's manifest by id, through a handle named `mesh`",
    call: 'mesh.update(',
    allowed: {
      'services/core/permissions/index.ts':
        'writes `permissions` and nothing else, behind the permission routes a person drives and with an audit event (spec `agent-permissions` D10)',
      'startup/steps/search-relay-mesh.ts':
        "the boot-time permission upgrade sweep (spec `agent-permissions` D13): `writeFolded` is typed to `permissions` and `enabledToolGroups` only, folded from the agent's own legacy fields, never runtime, model or effort. Moved out of index.ts unchanged",
      'startup/steps/team-room-relay-adapters.ts':
        "the boot-time carry of a Claude account the '0.87.0' config migration renamed (spec `claude-account-fleet` §6 R): `setAccount` writes `account` and nothing else. Moved out of index.ts unchanged, where it shared the entry above",
    },
  },
  {
    what: "writes any agent's manifest by id, through a non-null `meshCore`",
    call: 'meshCore!.update(',
    allowed: {},
  },
  {
    what: "writes any agent's manifest by id, through an optional `meshCore`",
    call: 'meshCore?.update(',
    allowed: {},
  },
  {
    // The file write beneath every door above. A caller that reaches it
    // directly skips `updateAgentManifest`'s field policy and the execution
    // gate together (DOR-2328 review).
    what: "writes an agent's `.dork/agent.json` directly, beneath every field policy",
    call: 'writeManifest(',
    allowed: {
      'services/core/agent-creator.ts':
        'creates a new agent workspace; a fresh id has no schedules following it',
      'services/core/operator/agent-updater.ts':
        '`updateAgentManifest`, the one edit path, whose callers are pinned in the entry above',
      'services/mesh/agent-mcp-server-service.ts':
        'writes `mcpServers` only, spreading the manifest it just read, so every other field lands unchanged',
      'services/mesh/ensure-dorkbot.ts':
        'boot-time DorkBot creation and upgrade: system flags, namespace, capabilities and display name, never runtime, model or effort',
      'routes/test-control.ts':
        'the test-control routes, which seed fixture agents: mounted by `app.ts` only under `DORKOS_TEST_RUNTIME`, and by the eval harness boot, never by a production start',
    },
  },
];

/** Every `.ts` file under `apps/server/src`, excluding tests and declaration files. */
async function productionSources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      files.push(...(await productionSources(full)));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

const SOURCES = await productionSources(SERVER_SRC);

/** One raw snapshot shared by the code-only and literal-name scans. */
const RAW: readonly (readonly [string, string])[] = await Promise.all(
  SOURCES.map(async (file) => [file, await readFile(file, 'utf-8')] as const)
);

/**
 * Every source, read and lexed ONCE, as `[relative path, code-only text]`.
 *
 * `codeOnly` is the repo's shared stripper (`scripts/lib/code-only.mjs`) — the
 * one place that knows how to tell code from prose, because three guards each
 * knowing it in a different, differently-broken way is what DOR-642 was. Read
 * its module doc before changing anything about what this scan can see. What
 * matters here: a token inside a comment or a string literal is not a call, and
 * a token inside a template SUBSTITUTION is.
 *
 * Hoisted because the corpus is static and the parser is not free: one lexing
 * pass over the 806 server sources costs ~1.3s (the regex pipeline it replaced
 * cost ~29ms over the 454 sources there were then). `callersOf` used to re-read
 * and re-lex all of them per protected effect, so the twelve assertions below
 * spent ~11.7s between them — against vitest's 5s DEFAULT per-test timeout.
 * Under load that failed three assertions on time alone, which is a flaky CI job
 * that says "ungated caller" when it means "slow". Lexing once is ~12x cheaper
 * and makes the whole file ~1s.
 *
 * The timeout is deliberately NOT raised instead: the work was gratuitous, and a
 * raised timeout would keep it while hiding the next regression in cost.
 *
 * What this lexing can and cannot see is asserted against this same corpus in
 * `code-only-corpus.test.ts` beside this file — including that every source
 * actually PARSES, since a file the parser chokes on scans as innocent.
 */
const LEXED: readonly (readonly [string, string])[] = RAW.map(
  ([file, text]) => [path.relative(SERVER_SRC, file), codeOnly(text, file)] as const
);

/** Files that call `call`, as paths relative to `apps/server/src`. */
function callersOf(call: string): string[] {
  const hits: string[] = [];
  // The token is ignored where it only appears inside prose: a TSDoc or a `//`
  // comment naming the function is documentation, not a call path. That removal
  // already happened in `codeOnly`, when the corpus was lexed.
  // Matched on an identifier boundary, so `isTrustedCaller(` is not read as a
  // call to `trustedCaller(` — a plain substring match reports the guard itself
  // as a bypass. A leading `.` is deliberately allowed, because a receiver
  // (`deps.uninstallFlow.uninstall(`) is still that call. Every regex
  // metacharacter in `call` is escaped, not just the paren: `meshCore?.update(`
  // would otherwise read as an optional `e` and match things it does not name.
  const pattern = new RegExp(`(?<![A-Za-z0-9_$])${call.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  for (const [relative, code] of LEXED) {
    if (pattern.test(code)) hits.push(relative);
  }
  return hits.sort();
}

describe('the managed credential store names (DOR-2086)', () => {
  it('appear in exactly one production module', () => {
    // `remote-credentials.ts` is the only place a managed secret's store name
    // is built. A second module spelling `remote-tunnel-` or `remote-edge-`
    // could read or overwrite a managed secret around every entry above. Read
    // RAW, comments and strings included: here the string IS the door.
    const hits: string[] = [];
    for (const [file, text] of RAW) {
      if (text.includes('remote-tunnel-') || text.includes('remote-edge-')) {
        hits.push(path.relative(SERVER_SRC, file));
      }
    }
    expect(hits.sort()).toEqual(['services/core/remote/remote-credentials.ts']);
  });
});

describe('no ungated path reaches a protected effect', () => {
  it('found the server sources to scan', () => {
    // A scan over an empty file list is vacuously green, which is the one way
    // this test could fail to do its job without saying so.
    expect(SOURCES.length).toBeGreaterThan(100);
  });

  for (const effect of PROTECTED_EFFECTS) {
    it(`${effect.call} is called only by modules that gate it`, () => {
      const actual = callersOf(effect.call);
      const allowed = Object.keys(effect.allowed).sort();
      const unexpected = actual.filter((f) => !allowed.includes(f));
      const missing = allowed.filter((f) => !actual.includes(f));

      expect(
        unexpected,
        unexpected.length
          ? `\n${unexpected.join('\n')}\n\n` +
              `These modules call ${effect.call} — which ${effect.what} — and are not on its ` +
              `allowlist in this file.\n\n` +
              `This is the DOR-467 defect class: a new surface reaching a guarded effect around ` +
              `the enforcement its capability twin honors. Either route it through ` +
              `registry.invoke (which gates), or gate it explicitly and add it here with the ` +
              `reason it is safe. Do not add it here without gating it.`
          : ''
      ).toEqual([]);

      // The reverse direction, so the allowlist cannot rot into a list of files
      // that no longer call this at all and quietly stop meaning anything.
      expect(
        missing,
        missing.length
          ? `\n${missing.join('\n')}\n\nThese are allowlisted for ${effect.call} but no longer ` +
              `call it. Remove them, so the allowlist keeps describing the real call graph.`
          : ''
      ).toEqual([]);
    });
  }
});
