import CryptoKit
import Foundation

// Pure policy: no file, network or Keychain access. Tests feed it plain values.

/// The only macOS user allowed to hold the App key or run either program.
let approverUser = "dorkos-approver"
let approverHome = "/Users/dorkos-approver"
/// Root-owned install folder. Neither program runs from anywhere else.
let installDirectory = "/usr/local/libexec/dorkos-approve"
let helperPath = installDirectory + "/security-approve"
let provisionerPath = installDirectory + "/security-approve-provision"
/// Agent-writable inbox. Everything read from here is untrusted input.
let sharedDirectory = "/Users/Shared/dorkos-approve"
let maxQueueBytes = 65_536
let maxReviewBytes = 1_048_576
/// Small enough that the whole list fits in the system confirm dialog.
let maxBatch = 8
/// The gate's sensitive-path pattern, copied verbatim so the owner sees which files
/// the gate itself treats as sensitive. Parity tests pin it to
/// `.github/scripts/fixtures/security-path-pattern.regex`.
let gatePathEntries = #"""
^\.claude/hooks/
^\.claude/settings\.json$
^apps/server/src/services/core/(auth|person-gate|turn-power|capabilities|capability-kit|agent-defaults|session-relay|approvals|permissions|operator|config|lan-access|remote|hub|hub-relay|cloud|safe-defaults|secret-file-scan|sign-in-landing|server-role|session-relay-doors|runtime-doors)/
^apps/server/src/services/core/mcp-tool-gate\.ts$
^apps/server/src/services/core/config-(manager|port)\.ts$
^apps/server/src/startup/compose/
^apps/server/src/(harness-boot|startup/steps/config-and-database)\.ts$
^apps/server/src/services/runtimes/connect/(credentials|doe-credentials|persist-provider-credential)\.ts$
^apps/server/src/services/core/(protected-paths|untrusted-text)/
^apps/server/src/services/core/runtime-seam/(session-location-store|person-draft-settings|session-birth-write|bind-session-write|recovery-birth-source|fresh-dm-birth|attach-turn-rules|computer-space-turns|decorate-runtime)\.ts$
^apps/server/src/startup/runtimes/(turn-(rules-wiring|tool-list)|space-turn-wiring|early-file-checks)\.ts$
^apps/server/src/services/runtimes/claude-code/messaging/launch/(required-launch|launch-base-options)\.ts$
^apps/server/src/services/runtimes/(claude-code/(turn-bounds|connector-turn-context|tool-turn/live-tool-turn)|codex/tool-turn/prepared-turn-settings)\.ts$
^apps/server/src/services/runtimes/(codex/tool-turn/tool-turn-context|(doe|opencode)/tool-turn/context|doe/execute-turn)\.ts$
^scripts/computer-entry-imports/
^packages/shared/src/turn-start-(hooks|carries)\.ts$
^packages/shared/src/send-policy-schemas\.ts$
^packages/shared/src/agent-send-schemas\.ts$
^apps/server/src/startup/steps/agent-persona-deps\.ts$
^apps/server/src/startup/steps/late-routes\.ts$
^apps/server/src/__tests__/setup/space-sources\.ts$
^apps/server/src/services/runtimes/claude-code/(folder-secrets|folder-settings|secret-files|shell-guard)/
^apps/server/src/services/runtimes/claude-code/audit-tool-hooks\.ts$
^apps/server/src/services/runtimes/(codex/policy|shared/policy|shared/tools)/
^apps/server/src/services/runtimes/opencode/messaging/protected-files\.ts$
^apps/server/src/services/runtimes/opencode/events/session-event-mapper\.ts$
^apps/server/src/services/runtimes/opencode/(messaging/(project-plugin-(guard|recheck)|keep-asks)|server-manager|sidecar-custody|tool-turn/prompt)\.ts$
^packages/shared/src/(git-hardening|directory-grants)\.ts$
^apps/server/src/services/core/(child-bundle|room-turn-ref|skills-ledger|room-conventions|room-worktree-name|connections-lease|agent-tool-kit|tool-names|sign-in-notices)/
^packages/shared/src/(chat-client-id|heartbeat-schemas|room-attachment-paths|connections-lease|computer-asks|approval-text|consent-entries|folder-allows-card|agent-facts|session-relay|session-relay-agent-computer)\.ts$
^packages/shared/src/session-relay-link\.ts$
^packages/shared/src/space-computers\.ts$
^packages/shared/src/run-fact-bound\.ts$
^apps/server/src/(startup|services/runtimes|services/harness)/computer-asks\.ts$
^apps/server/src/(startup|services/runtimes|services/harness|services/session/turn-port|services/diff)/agent-facts\.ts$
^apps/server/src/services/harness/marketplace-repo-key\.ts$
^apps/server/src/startup/steps/core-stores\.ts$
^apps/server/src/startup/member-directory\.ts$
^apps/server/src/startup/agent-tool-reach/
^apps/server/src/services/session/turn-context/index\.ts$
^apps/server/src/services/runs/(recovery/continue-after-restart|effects/start-payload)\.ts$
^packages/shared/src/(turn-port|space-turn-port|early-file-checks|canvas-(commands|source-key)|account-projects)\.ts$
^apps/server/src/services/runtimes/(claude-code/(sessions/session-store|claude-code-runtime)|doe/doe-runtime)\.ts$
^packages/shared/src/turn-(origin|origin-marks|command-intent)\.ts$
^packages/shared/src/(turn-rules|session-folders|send-policy-schemas|mark-source)\.ts$
^packages/shared/src/(tools-port|computer-records|computer-kit|mcp-limits|secret-text)\.ts$
^apps/server/src/services/record/activity/runtime-config-activity\.ts$
^packages/shared/src/computer-records/
^apps/server/src/services/runs/records/
^apps/server/src/services/runs/wire-receipts/
^apps/server/src/services/session/turn-port/pause/
^apps/server/src/services/runs/pause/
^apps/server/src/startup/wire-tools/
^apps/server/src/services/conversations/chat-origin/chat-rekey\.ts$
^apps/server/src/services/session/recovery/rekey-metadata\.ts$
^apps/server/src/services/notifications/(emitters/run-lifecycle|secret-file-notifications)\.ts$
^packages/shared/src/chat-origin\.ts$
^apps/server/src/startup/(space-views|register-claude-code-facts)\.ts$
^apps/server/src/services/core/record-producer/
^apps/server/src/startup/records/(record-ports|live-run-read|runless-marks)\.ts$
^apps/server/src/services/runtimes/claude-code/sessions/identity/sdk-session-rebind\.ts$
^apps/server/src/startup/records/relay-audit-writer\.ts$
^packages/shared/src/(package-runtime-state|file-digest|path-refusal|tree-disclosures|confirmation|mcp-auth-evidence|merged-holds)\.ts$
^apps/server/src/services/conversations/chat-origin/carried-level\.ts$
^apps/server/src/services/notifications/computer-records/
^apps/server/src/services/session/turn-port/computer-turn-port\.ts$
^apps/server/src/services/session/turn-port/live-runs\.ts$
^apps/server/src/services/session/resolution/session-key-registry\.ts$
^apps/server/src/services/runtimes/codex/(tool-turn/(outside-text-reads|launch-folder)|app-server/background-work|transport/app-server-turn-failures)\.ts$
^scripts/in-session-direct/
^scripts/__tests__/check-in-session-direct\.test\.ts$
^apps/server/src/services/session/package-commands/
^apps/server/src/services/core/usage/account-ranking\.ts$
^apps/server/src/services/core/usage/runtime-accounts\.ts$
^apps/server/src/services/core/usage/account-eligibility\.ts$
^apps/server/src/services/runtimes/claude-code/credits-root\.ts$
^apps/server/src/services/runtimes/claude-code/claude-config-dir\.ts$
^apps/server/src/services/runtimes/claude-code/accounts/(account-login-metadata|account-probe|account-probe-kit-tool)\.ts$
^apps/server/src/services/health/account-signin-policy\.ts$
^packages/shared/src/turn-account\.ts$
^apps/server/src/startup/turn-account-facts\.ts$
^apps/server/src/services/core/git-status\.ts$
^apps/server/src/lib/(caller-authority|caller-principal|file-route-guards|person-without-session|http/account-decision-bar|http/own-origin-write|http/person-bar|http/program-credential)\.ts$
^apps/server/src/lib/secret-store/
^apps/server/src/lib/sends/
^apps/server/src/lib/program-reach/
^apps/server/src/lib/trusted-origins\.ts$
^apps/server/src/services/communities/remote/
^apps/server/src/env\.ts$
^apps/server/src/index\.ts$
^apps/server/src/computer-entry\.ts$
^apps/server/src/__tests__/computer-entry(-imports\.test\.ts|-imports-baseline\.json|-graph\.ts|-(wire|turns|crash)\.test\.ts|\.test\.ts)$
^apps/server/src/__tests__/fixtures/computer-entry-(graph|wire)/
^apps/server/eslint-rules/(sides\.json|computer-wall\.js)$
^scripts/lib/code-only\.mjs$
^apps/server/src/lib/process/
^apps/server/src/(http|routes|middleware)/
^apps/server/src/services/(connectors|relay|extensions|mesh|browser|session/local-browser|core/browser-registry|session/chat-rows)/
^apps/server/src/services/session/browser-viewers/viewer-person\.ts$
^apps/server/src/services/session/catalog/session-list-space-view\.ts$
^apps/server/src/db/migrations/
^drizzle/
(^|/)drizzle/
^packages/shared/src/schemas\.ts$
^packages/shared/src/ui-state-schema\.ts$
^packages/shared/src/(signed-in-devices|canvas-doc-routes)\.ts$
^packages/cli/src/lib/agent-browser/
^packages/cli/src/(consent-config-store|harness-consent|harness-[a-z-]+)\.ts$
^packages/(relay|mesh|a2a-gateway|extension-api|connector-providers|cloud-api)/
^\.github/
^scripts/(release|publish)
^packages/cli/scripts/(release-gate|release-branch)/
^packages/cli/scripts/release-cli\.ts$
^scripts/test-release-(gate|record)\.sh$
^scripts/test-release-window-(check|backmerge|queue)\.sh$
^ci/required-checks\.json$
^scripts/security-paths-check
^scripts/(arm-door|qa-real-data|design-ok|queue-repeat-guard|queue-reentry|queue-supersede|queue-ejection-wait|flake-rerun|pr-gates-check|security-findings)\.sh$
^scripts/(daily-release|classify-review-failure|review-gh|review-mode|security-verdict-check)\.sh$
^scripts/test-daily-release(-rehearse|-rebackmerge|-cut|-inputs)?\.sh$
^scripts/ci/(tag-is-on-main|release-branch-contents|exact-revert-check|review-release-pr-trust|community-pg-green|security-read)\.sh$
^scripts/ci/community-pg-green\.jq$
^ci/security/
^scripts/check-design-tokens\.ts$
^scripts/design-tokens/
^apps/server/eslint-rules/owner-checks\.(js|baseline\.json)$
^scripts/owner-checks/
^scripts/ratchets/(registry|ratchet)\.ts$
^apps/server/src/services/core/member-checks/
^apps/server/src/services/work-queue/
^apps/server/src/services/todos/
^apps/server/src/startup/steps/(computer-owner|permissions/local-browser-outside-turn)\.ts$
^apps/server/src/services/core/computer-owner/
^apps/server/src/services/rooms/(author-registry|operator-author|room-trigger/turn-starter|service/room-caller-author)\.ts$
^tools/security-approve/
^apps/desktop/
^apps/server/src/services/core/event-fan-out
^apps/server/src/services/rooms/manage/room-membership\.ts$
^apps/server/src/services/rooms/(service|awaiting)/room-awaiting\.ts$
^apps/server/src/services/rooms/service/
^apps/server/src/services/rooms/messages/
^apps/server/src/services/rooms/manage/
^apps/server/src/services/rooms/manage/room-directory\.ts$
^apps/server/src/services/rooms/room-service\.ts$
^apps/server/src/services/rooms/room-capabilities\.ts$
^apps/server/src/services/rooms/visible-rooms-for-caller\.ts$
^apps/server/src/services/rooms/ensure-team-room\.ts$
^apps/server/src/services/communities/local/
^apps/server/src/services/rooms/direct-chat/
^apps/server/src/services/rooms/reseat/
^apps/server/src/services/rooms/handoff/
^apps/server/src/services/rooms/follow/room-follow-service\.ts$
^apps/server/src/services/rooms/handles/rename-author-handle\.ts$
^apps/server/src/services/rooms/attachments/protected-file-checks\.ts$
^apps/server/src/services/rooms/index\.ts$
^apps/server/src/services/core/links/link-lookups\.ts$
^apps/server/src/services/canvas/doc-channel/http-composition\.ts$
^apps/server/src/services/canvas/doc-channel/doors/
^apps/server/src/lib/relay/
^apps/server/src/services/canvas/doc-channel/writes/authority-policy\.ts$
^apps/server/src/services/session/browser-seat/ui-control\.ts$
^apps/server/src/services/rooms/seat/
^apps/server/src/services/session/running-chats/chat-count-kit-tool\.ts$
^apps/server/src/services/canvas/seat/
^apps/server/src/services/session/browser-seat/(room-canvas-write|read-canvas-document|ui-state-report)\.ts$
^apps/server/src/startup/steps/rooms\.ts$
^apps/server/src/startup/steps/connector-services\.ts$
^apps/server/src/services/rooms/manage/room-turn-control\.ts$
^apps/server/src/startup/steps/team-room-relay-adapters\.ts$
^apps/server/src/startup/steps/connector-events-approvals\.ts$
^apps/server/src/startup/relay-adapters\.ts$
^apps/server/src/services/runtimes/(claude-code/(tool-gate/|turn-permission\.ts$|messaging/(interactive-handlers|launch-resolver|permission-mode-guard|turn-context/tasks-tools-context)\.ts$|mcp-tools/(index|session-turn-facts|tool-exposure|helper-calls)\.ts$)|shared/approval-verdict-block\.ts$|opencode/messaging/approvals\.ts$|doe/approvals\.ts$)
^apps/server/src/services/(spaces|identity|computers|memory|marketplace|marketplace-mcp|terminal|core-extensions|mcp-apps)/
^apps/server/src/core-extensions/
^apps/server/src/services/space-computers/
^apps/server/src/services/tools-port/
^apps/server/src/services/runtimes/connector-mcp/
^apps/server/src/services/runtimes/opencode/mcp/
^apps/server/src/services/runtimes/doe/mcp\.ts$
^apps/server/src/services/runtimes/(codex/(agent-context|codex-runtime)|opencode/(messaging/turn-context|opencode-runtime)|doe/(context|tools)|connectors/open-connector-turn)\.ts$
^apps/server/src/services/runtimes/shared/dorkos-mcp-injection\.ts$
^apps/server/src/services/runtimes/connector-tools\.ts$
^apps/server/src/startup/computer-mcp-bridge\.ts$
^apps/server/src/services/rooms/(limits|repo|turn-guards|session-bindings)/
^apps/server/src/services/session/(origin|turn-identity|launch|reads)/
^apps/server/src/services/conversations/
^apps/server/src/services/(tasks|core/agent-identity|core/external-mcp)/
^packages/db/(drizzle|src/schema)/
^apps/server/src/lib/http/agent-identity-header\.ts$
^apps/server/src/services/core/streams/
^apps/server/src/startup/upgrade-guards\.ts$
^apps/server/src/startup/person-gate\.ts$
^apps/server/src/startup/programs\.ts$
^apps/server/src/startup/space-computers\.ts$
^apps/server/src/startup/computers/remote-hand-over\.ts$
^apps/server/src/startup/computers/remote-pauses\.ts$
^apps/server/src/startup/hub/key-audit\.ts$
^apps/server/src/startup/steps/after-listen\.ts$
^apps/server/src/config/background-deadline\.ts$
^apps/server/src/services/core/mac-home/
^apps/server/src/startup/mac-home/
^apps/server/src/lib/(request-classifier|server-role)\.ts$
^apps/server/src/startup/test-composition/
^apps/server/src/startup/steps/boot-upgrades/fold-agent-ids\.ts$
^apps/server/src/startup/steps/boot-upgrades/agent-id-fold/
^packages/shared/src/agent-id-fold\.ts$
^apps/server/src/lib/identity/agent-id-fold\.ts$
^packages/db/src/agent-id-columns\.ts$
^apps/server/src/lib/instance-id\.ts$
^apps/server/src/startup/steps/session-services\.ts$
^apps/server/src/services/core/agent-observation/outside-change-observer\.ts$
^apps/server/src/services/notifications/emitters/install-id-missing\.ts$
^apps/server/src/lib/git-safety\.ts$
^packages/shared/src/safe-git\.ts$
^apps/server/src/services/session/message-dispatcher(\.ts$|/)
^apps/server/src/services/core/runtime-registry\.ts$
^apps/server/src/services/(workspace|record/audit|heartbeats|session/fleet|work-graph)/
^apps/server/src/services/core/agent-computer/
^apps/server/src/startup/steps/capabilities\.ts$
^apps/server/src/startup/steps/capability-wiring/
^apps/server/src/startup/describe-approval-capability\.ts$
^packages/shared/src/(child-environment|project-environment)\.ts$
^packages/cli/src/(lib/project-env|env)\.ts$
^apps/server/src/services/runtimes/shared/runtime-environment(-config)?\.ts$
^apps/server/src/services/runtimes/shared/awareness/
^apps/server/src/lib/event-stream/global-event-frames\.ts$
^apps/server/src/services/session/catalog/session-list-broadcaster\.ts$
^apps/server/src/services/core/(agent-templates/(template-downloader|template-gate|tree-disclosures)|credential-provider)\.ts$
^apps/server/src/__tests__/(child-env-census\.(test\.ts|json)|child-env-scan\.ts|git-token-kinds\.test\.ts|person-bar-census\.test\.ts)$
^packages/cli/src/lib/__tests__/project-env-census\.test\.ts$
^apps/server/src/services/runtimes/shared/__tests__/runtime-launch-census\.test\.ts$
^apps/server/src/services/rooms/handoff/outbox/
^apps/server/src/services/rooms/room-turn-runner\.ts$
^apps/server/src/services/rooms/turn-door/
^apps/server/src/services/runs/
^apps/server/src/services/runs/wakes/
^apps/server/src/services/publishing-copy/
^apps/server/src/startup/publishing/publishing-copy\.ts$
^packages/shared/src/config-schema/publishing\.ts$
^apps/server/src/services/runtimes/claude-code/(warm-ceiling|sessions/persistent-dispatch|sessions/dispatch/asks-between-turns|sessions/dispatch/per-turn-state|sessions/session-turn-windows)\.ts$
^apps/server/src/services/runtimes/claude-code/(end-sessions|sessions/tracked-spawn|sessions/warm-process-ledger)\.ts$
^apps/server/src/services/runtimes/claude-code/sessions/processes/
^apps/server/src/services/runtimes/(__tests__/words-after-start|claude-code/__tests__/words-wait-for-start)\.test\.ts$
^apps/server/src/services/session/__tests__/turn-start-gate\.test\.ts$
^packages/shared/src/dispatch-hold\.ts$
^apps/server/src/services/runtimes/claude-code/messaging/classifier-context\.ts$
^apps/server/src/services/runtimes/claude-code/sessions/frames/
^apps/server/src/services/session/runtime-turns/
^apps/server/src/services/session/turn-port/
^apps/server/src/services/core/mcp-server\.ts$
^apps/server/src/services/runtimes/opencode/messaging/compaction-model\.ts$
^apps/server/src/(services/core/self-description/dorkos-registry|startup/steps/work-graph)\.ts$
^packages/shared/src/permissions/
^packages/shared/src/wire/
^packages/shared/src/(permission-semantics|config-permissions|agent-browser|agent-runtime|untrusted-text|approval-schemas|extension-approval-schemas|cloud-origin|activity-schemas|capabilities|work-graph-reads|audit-schemas)\.ts$
^packages/shared/src/program-schemas\.ts$
^apps/server/src/services/publishing/
^apps/server/src/lib/publishing/
^packages/shared/src/(dork-ref|publishing-schemas)\.ts$
^packages/shared/src/telemetry-(consent|region)\.ts$
^apps/server/src/lib/distribution/
^packages/cli/scripts/build-stamp\.ts$
^\.agents/flow/
^\.dork/plugins/flow/config/
(^|/)[pP][aA][cC][kK][aA][gG][eE]\.[jJ][sS][oO][nN]$
(^|/)\.npmrc$
(^|/)patches/
(^|/)\.pnpmfile\.cjs$
(^|/)\.nvmrc$
(^|/)\.node-version$
(^|/)codeowners$
^pnpm-lock\.yaml$
^pnpm-workspace\.yaml$
turn-ceiling
continuation-hold
agent-level
"""#
/// The entries above, one per line, joined with `|` the way the gate joins its own list.
let gatePathPattern = gatePathEntries
  .split(separator: "\n")
  .map { $0.trimmingCharacters(in: .whitespaces) }
  .filter { !$0.isEmpty }
  .joined(separator: "|")

struct QueueEntry: Equatable, Hashable {
  let pr: Int
  let sha: String
}

/// Accepts only `<pr> <40-hex-sha>` lines. Anything else is counted, never shown.
func parseQueue(_ data: Data) -> (entries: [QueueEntry], refused: Int) {
  guard let text = String(data: data, encoding: .utf8) else { return ([], 1) }
  var entries: [QueueEntry] = []
  var refused = 0
  for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
    let parts = line.split(separator: " ", omittingEmptySubsequences: false)
    guard parts.count == 2,
      parts[0].range(of: "^[1-9][0-9]{0,6}$", options: .regularExpression) != nil,
      parts[1].range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil,
      let pr = Int(parts[0])
    else {
      refused += 1
      continue
    }
    let entry = QueueEntry(pr: pr, sha: String(parts[1]))
    if entries.contains(entry) { continue }
    if entries.count == maxBatch {
      refused += 1
      continue
    }
    entries.append(entry)
  }
  return (entries, refused)
}

/// Paths that can change the gate, its owners or this approver. A PR touching
/// any of them is never batched: it gets its own confirmation with its diff shown.
func needsOwnConfirmation(_ path: String) -> Bool {
  let lower = path.lowercased()
  let name = lower.split(separator: "/").last.map(String.init) ?? lower
  return lower.hasPrefix(".github/") || name == "codeowners"
    || lower.hasPrefix("tools/security-approve/") || lower.hasPrefix("ci/security-")
    || lower == "ci/required-checks.json" || lower == "packages/ci-steward/src/rulesets.ts"
    || lower == "scripts/security-paths-check.mjs"
}

/// True when the gate itself would treat this path as security-sensitive. Mirrors
/// `touchesSecurity` in `.github/scripts/security-gate.mjs`: the exact match first, then
/// a case-insensitive match on the path and its full-fold and NFKC-then-full-fold forms.
func touchesGate(_ path: String) -> Bool {
  func fullFold(_ text: String) -> String {
    text.precomposedStringWithCanonicalMapping.lowercased().uppercased().lowercased()
  }
  if path.range(of: gatePathPattern, options: .regularExpression) != nil { return true }
  return [path, fullFold(path), fullFold(path.precomposedStringWithCompatibilityMapping)].contains {
    $0.range(of: gatePathPattern, options: [.regularExpression, .caseInsensitive]) != nil
  }
}

/// First 16 hex (64 bits, so it cannot be ground) of SHA-256 over the sorted
/// `<pr> <sha>` lines, each ending in a newline, shown as four groups of four. `enqueue.sh --digest` computes the same value from Security's side;
/// The owner approves only when the two match.
func listDigest(_ entries: [QueueEntry]) -> String {
  let text = Set(entries.map { "\($0.pr) \($0.sha)" }).sorted().map { $0 + "\n" }.joined()
  let hex = SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  let short = Array(hex.prefix(16))
  return stride(from: 0, to: 16, by: 4).map { String(short[$0..<$0 + 4]) }.joined(separator: " ")
}

/// GitHub text (titles, file names) is still agent-written. Strip anything that
/// could move the cursor, recolor or reorder the terminal, then cap the length.
func terminalSafe(_ text: String, limit: Int = 72) -> String {
  let unsafe: Set<Unicode.GeneralCategory> = [
    .control, .format, .lineSeparator, .paragraphSeparator, .privateUse, .surrogate, .unassigned,
  ]
  var scalars = String.UnicodeScalarView()
  scalars.append(contentsOf: text.unicodeScalars.filter { !unsafe.contains($0.properties.generalCategory) })
  let clean = String(scalars)
  return clean.count <= limit ? clean : String(clean.prefix(limit - 1)) + "…"
}

/// A HINT, not proof: any agent can write the review folder. It filters honest
/// mistakes; the file list the owner reads and the list digest are the real checks.
/// Matches only `pr-<n>.md` or `pr-<n>-….md` that names the exact SHA.
func reviewNamesSHA(fileName: String, contents: Data, pr: Int, sha: String) -> Bool {
  guard fileName.range(of: "^pr-\(pr)([^0-9][^/]*)?\\.md$", options: .regularExpression) != nil
  else { return false }
  return contents.range(of: Data(sha.utf8)) != nil
}

struct RunnerFacts {
  let user: String?
  let home: String?
  let uid: uid_t
  let euid: uid_t
  let stdinIsTerminal: Bool
}

/// Both programs run only as the approver user, attended, at a terminal.
func checkRunner(_ facts: RunnerFacts) throws {
  guard facts.user == approverUser, facts.home == approverHome, facts.uid == facts.euid,
    facts.uid != 0
  else {
    throw ApprovalError(message: "Run this as the \(approverUser) user, not as \(facts.user ?? "?")")
  }
  guard facts.stdinIsTerminal else {
    throw ApprovalError(message: "Run this from Terminal; it needs a person at the keyboard")
  }
}

struct PathFacts {
  let owner: uid_t
  let mode: UInt16
  let isSymlink: Bool
}

/// The running program and every folder above it must be root-owned and
/// writable by nobody else, so no agent can swap the binary under the pin.
func checkInstall(
  executable: String, resolved: String, expected: String, facts: (String) -> PathFacts?
) throws {
  guard executable == expected, resolved == expected else {
    throw ApprovalError(message: "Run this only from \(expected)")
  }
  var path = expected
  while true {
    guard let info = facts(path), !info.isSymlink, info.owner == 0, info.mode & 0o022 == 0 else {
      throw ApprovalError(message: "\(path) must be owned by root and writable only by root")
    }
    if path == "/" { return }
    let parent = (path as NSString).deletingLastPathComponent
    path = parent.isEmpty ? "/" : parent
  }
}

/// The key lives only in a Keychain inside the approver's own home.
func checkKeychainPath(resolved: String) throws {
  guard resolved.hasPrefix(approverHome + "/Library/Keychains/"), resolved.hasSuffix(".keychain-db"),
    !resolved.contains("/../")
  else {
    throw ApprovalError(message: "Keychain must be inside \(approverHome)/Library/Keychains")
  }
}
