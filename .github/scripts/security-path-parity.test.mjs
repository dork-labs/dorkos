/* global URL */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  joinPathEntries,
  securityDeepPathPattern,
  securityPathPattern,
  touchesSecurity,
} from './security-gate.mjs';

// The reviewed list, one entry per line (each a pattern alone), joined with `|`.
const referenceList = readFileSync(
  new URL('./fixtures/security-path-pattern.regex', import.meta.url),
  'utf8'
);
const reference = joinPathEntries(referenceList);
const root = fileURLToPath(new URL('../../', import.meta.url));

test('gate pattern equals Security reference', () => {
  assert.equal(securityPathPattern(), reference, 'the gate reads another list than the reference');
  assert.ok(securityDeepPathPattern(), 'the deep-review list is missing');
});

/** The entries of a list, one per non-empty line, trimmed, in order. */
const entriesOf = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** Policy.swift's raw multi-line list, between `#"""` and `"""#`. */
const swiftList = () =>
  /^let gatePathEntries = #"""\n([\s\S]*?)\n"""#$/m.exec(
    readFileSync(resolve(root, 'tools/security-approve/Policy.swift'), 'utf8')
  )?.[1];

test('the approval helper shows the owner the same gate pattern', () => {
  const copy = swiftList();
  assert.ok(copy, 'tools/security-approve/Policy.swift has no gatePathEntries block');
  assert.equal(joinPathEntries(copy), reference, 'Policy.swift gatePathEntries differs');
});

test('the two homes hold the same entries, one per line, in the same order', () => {
  const fixture = entriesOf(referenceList);
  assert.deepEqual(
    entriesOf(swiftList() ?? ''),
    fixture,
    'Policy.swift entries differ from the fixture'
  );
  assert.equal(new Set(fixture).size, fixture.length, 'an entry repeats');
  for (const entry of fixture) assert.doesNotThrow(() => joinPathEntries(entry), entry);
});

const additions = [
  ['packages/a/patches/b.patch', 'packages/a/patches-old/b.patch'],
  ['.node-version', '.node-versions'],
  ['apps/client/.node-version', 'apps/client/node-version'],
  ['CODEOWNERS', 'CODEOWNERS.md'],
  ['docs/CODEOWNERS', 'docs/CODEOWNERSx'],
  ['Codeowners', 'docs/codeowners-guide.md'],
  ['.NPMRC', '.NPMRC.backup'],
  ['.PNPMFILE.CJS', '.PNPMFILE.CJS.old'],
  ['PATCHES/dependency.patch', 'PATCHES-old/dependency.patch'],
  ['PNPM-LOCK.YAML', 'PNPM-LOCK.YAML.old'],
  ['Pnpm-Workspace.yaml', 'Pnpm-Workspaces.yaml'],
  ['.NVMRC', '.NVMRCx'],
  ['pacKage.json', 'pacKage.jsonx'],
  ['patcheſ/dependency.patch', 'patcheſ-old/dependency.patch'],
  ['.npmrc', '.npmrc.backup'],
  ['apps/client/.npmrc', 'apps/client/npmrc'],
  ['patches/dependency.patch', 'patches-old/dependency.patch'],
  ['packages/shared/patches/dependency.patch', 'packages/shared/patches-old/dependency.patch'],
  ['.pnpmfile.cjs', '.pnpmfile.cjs.old'],
  ['packages/shared/.pnpmfile.cjs', 'packages/shared/pnpmfile.cjs'],
  ['.nvmrc', '.nvmrcx'],
  ['apps/client/.nvmrc', 'apps/client/nvmrc'],
  ['PACKAGE.JSON', 'PACKAGE.JSONX'],
  ['apps/client/Package.Json', 'apps/client/Package.Jsonx'],
  ['packages/shared/pAcKaGe.JsOn', 'packages/shared/pAcKaGe.JsOnx'],
  ['package.json', 'package.jsonx'],
  ['apps/client/package.json', 'apps/client/package.jsonx'],
  ['packages/shared/package.json', 'packages/shared/packages.json'],
  ['pnpm-lock.yaml', 'pnpm-lock.yamlx'],
  ['pnpm-workspace.yaml', 'pnpm-workspaces.yaml'],
  [
    'apps/server/src/services/core/event-fan-out.ts',
    'apps/server/src/services/core/event-fanning-out.ts',
  ],
  [
    'apps/server/src/services/rooms/manage/room-membership.ts',
    // The whole manage folder is on the list since G8b PR 4, so the look-alike sits beside it.
    'apps/server/src/services/rooms/room-membership.ts',
  ],
  [
    'apps/server/src/services/rooms/service/room-awaiting.ts',
    'apps/server/src/services/rooms/awaiting/room-awaiting.tsx',
  ],
  [
    'apps/server/src/services/rooms/awaiting/room-awaiting.ts',
    'apps/server/src/services/rooms/awaitings/room-awaiting.ts',
  ],
  ['.agents/flow/config.json', '.agents/flower/config.json'],
  ['.dork/plugins/flow/config/local.json', '.dork/plugins/flow/configuration/local.json'],
  // T17c (#5326): an agent's own Files & commands stop is read here, and it fails
  // closed until the permission gate loads, so a change here is a gate change.
  [
    'apps/server/src/services/core/agent-defaults/agent-execution-defaults.ts',
    'apps/server/src/services/core/agent-defaultsx/agent-execution-defaults.ts',
  ],
  // DOR-3366: #3223 changed the desktop main process and was called "no security paths".
  // Security gates the whole desktop app as one entry (#dorkos, 2026-10-27).
  ['apps/desktop/src/main/index.ts', 'apps/desktopx/src/main/index.ts'],
  ['apps/desktop/build/entitlements.mac.plist', 'apps/desktop-notes/build/entitlements.mac.plist'],
  ['apps/desktop/src/server-entry.ts', 'apps/client/src/server-entry.ts'],
  ['apps/desktop/electron-builder.yml', 'apps/desktop-notes/electron-builder.yml'],
  ['apps/desktop/scripts/build-server.ts', 'apps/desktopx/scripts/build-server.ts'],
  // S2 from Security's #3375 review: the design-token guard runs from the PR's own
  // code, so an edit that makes it always pass must wait for Security. Its tests stay
  // ungated: changing them alone cannot change what the guard decides.
  ['scripts/check-design-tokens.ts', 'scripts/check-design-tokens.test.ts'],
  ['scripts/design-tokens/rule-guard.ts', 'scripts/design-tokensx/rule-guard.ts'],
  ['scripts/design-tokens/fixtures/rules.json', 'scripts/__tests__/check-design-tokens.test.ts'],
  // Everything under ci/security/ is Security's (the review lens, the signers file
  // pr-gates trusts, the findings recipients, anything added later), and so are
  // pr-gates' check script and the findings script. Their fixtures stay ungated.
  ['ci/security/review-lens.md', 'ci/securityx.md'],
  ['ci/security/allowed_signers', 'ci/security-verdict-app.md'],
  // How Security's sign-offs are counted, sourced by pr-gates-check.sh and release-gate.sh.
  ['ci/security/signoff.sh', 'scripts/lib/signoff.sh'],
  ['ci/security/findings-recipients.txt', 'docs/ci/security/findings-recipients.txt'],
  ['ci/security/x.txt', 'ci/securityx/x.txt'],
  ['scripts/pr-gates-check.sh', 'scripts/test-pr-gates-check.sh'],
  ['scripts/security-findings.sh', 'scripts/test-security-findings.sh'],
  // queue-reentry turns auto-merge back on with a write token (#4273), like queue-repeat-guard.
  ['scripts/queue-reentry.sh', 'scripts/test-queue-reentry.sh'],
  // queue-supersede cancels queue runs with an actions: write token (DOR-5579).
  ['scripts/queue-supersede.sh', 'scripts/test-queue-supersede.sh'],
  // Both run main's copy with an actions: write token, like queue-supersede.
  ['scripts/queue-ejection-wait.sh', 'scripts/test-queue-ejection-wait.sh'],
  ['scripts/flake-rerun.sh', 'scripts/test-flake-rerun.sh'],
  // The daily release's driver, the scripts it sources, its tag and branch checks (DOR-5574),
  // and the scripts the review and security-verdict workflows run. Their tests and fixtures stay
  // ungated, except the daily release's suites, which pin its permissions, skips and bounds (S2).
  ['scripts/daily-release.sh', 'scripts/daily-releases.sh'],
  ['scripts/test-daily-release.sh', 'scripts/test-daily-releases.sh'],
  ['scripts/test-daily-release-rehearse.sh', 'scripts/test-daily-release.sh.bak'],
  // The REBACKMERGE suite pins the close-and-delete step's bounds and its token (DOR-5574).
  ['scripts/test-daily-release-rebackmerge.sh', 'scripts/test-daily-release-rebackmerges.sh'],
  // The cut suite pins the cut's order, its recovery, PREVIOUS and the Chromium check (DOR-5123).
  ['scripts/test-daily-release-cut.sh', 'scripts/test-daily-release-cuts.sh'],
  // The inputs suite pins the manual release's checks and the marker a dispatched cut writes (Q7).
  ['scripts/test-daily-release-inputs.sh', 'scripts/test-daily-release-input.sh'],
  ['scripts/release/daily-release-inputs.sh', 'scripts/test-daily-release-inputss.sh'],
  ['scripts/release/daily-release-rehearse.sh', 'scripts/test-daily-release-rehearsal.sh'],
  ['scripts/release/daily-release-cut.sh', 'scripts/ci/daily-release-cut.sh'],
  ['scripts/release/daily-release-previous.sh', 'scripts/test-daily-release-previous.sh'],
  ['scripts/classify-review-failure.sh', 'scripts/classify-review-failures.sh'],
  ['scripts/review-gh.sh', 'scripts/fixtures/review-gh/permissive-helper.sh'],
  ['scripts/review-mode.sh', 'scripts/test-review-mode.sh'],
  ['scripts/security-verdict-check.sh', 'scripts/test-security-verdict-check.sh'],
  ['scripts/ci/tag-is-on-main.sh', 'scripts/test-tag-is-on-main.sh'],
  ['scripts/ci/release-branch-contents.sh', 'scripts/test-release-branch-contents.sh'],
  // pr-gates passes an exact auto-revert on this script's word (Dec 9); its fixtures stay ungated.
  ['scripts/ci/exact-revert-check.sh', 'scripts/test-exact-revert-check.sh'],
  // The review runs main's copy of this to lift restrict_untrusted_prs on the daily release's two
  // bot PRs (#5730, #5732); its fixtures stay ungated.
  ['scripts/ci/review-release-pr-trust.sh', 'scripts/test-review-release-pr-trust.sh'],
  // publish-community.yml publishes the Spaces image on this script's word, including on a
  // release commit's parent's run (#5734); its fixtures stay ungated.
  ['scripts/ci/community-pg-green.sh', 'scripts/test-community-pg-green.sh'],
  // The jq it runs decides the verdict, so it is gated too (Security, #5734).
  ['scripts/ci/community-pg-green.jq', 'scripts/ci/community-pg-green.jqx'],
  // pr-gates accepts Security's pre-open read marker on this script's word, on a PR the cloud
  // review refuses (Dec 16); its fixtures stay ungated. Its path list is under ci/security/.
  ['scripts/ci/security-read.sh', 'scripts/test-security-read.sh'],
  ['ci/security/lens-refused-paths', 'ci/security-lens-refused-paths'],
  // The release tag and publish gate (#4660): what it runs, the gate script's fixtures,
  // the release-branch proof, the CLI publish step and the required set the gate reads.
  [
    'packages/cli/scripts/release-gate/ship-proof.ts',
    'packages/cli/src/__tests__/release-ship-proof.test.ts',
  ],
  ['packages/cli/scripts/release-branch/proof.ts', 'packages/cli/scripts/release-branchx/proof.ts'],
  ['packages/cli/scripts/release-cli.ts', 'packages/cli/scripts/release-cli.tsx'],
  ['scripts/test-release-gate.sh', 'scripts/test-release-gates.sh'],
  // The release record (DOR-5574, Security R4): its suite pins the job's permissions.
  ['scripts/release-record.sh', 'scripts/ci/release-record.sh'],
  ['scripts/test-release-record.sh', 'scripts/test-release-records.sh'],
  ['ci/required-checks.json', 'ci/required-checks.md'],
  // DOR-4972: the work graph's reads decide what a reader sees of a chat, the claim
  // service writes their history, `namesPerson` in the registry is the owner rule, the
  // composition root wires the claim recorder, and the shared shapes say what a reader gets.
  [
    'apps/server/src/services/work-graph/reads/work-item-chats.ts',
    'apps/server/src/services/work-graphs/a.ts',
  ],
  [
    'apps/server/src/services/conversations/claims/work-claim-service.ts',
    'apps/server/src/services/conversationsx/a.ts',
  ],
  [
    'apps/server/src/services/core/self-description/dorkos-registry.ts',
    'apps/server/src/services/core/self-description/dorkos-registry-docs.ts',
  ],
  [
    'apps/server/src/startup/steps/work-graph.ts',
    'apps/server/src/startup/steps/work-graph-links.ts',
  ],
  ['packages/shared/src/work-graph-reads.ts', 'packages/shared/src/work-graph-reads-old.ts'],
  ['packages/shared/src/wire/features.ts', 'packages/shared/src/wired/features.ts'],
  ['packages/shared/src/session-relay.ts', 'packages/shared/src/session-relays.ts'],
  [
    'packages/shared/src/session-relay-agent-computer.ts',
    'packages/shared/src/session-relay-agent-computers.ts',
  ],
  // DOR-5286 (W2): the link messages and their signed transcripts, v1 of them.
  ['packages/shared/src/session-relay-link.ts', 'packages/shared/src/session-relay-links.ts'],
  // DOR-5484 (C10-2): the run fact that links a tool binding to its run.
  ['packages/shared/src/run-fact-bound.ts', 'packages/shared/src/run-fact-bounds.ts'],
  // DOR-5168 (W5): the computer record, its shapes, and the boot that repairs it and decides
  // `linkedBy`.
  [
    'apps/server/src/services/space-computers/records.ts',
    'apps/server/src/services/space-computer/records.ts',
  ],
  ['packages/shared/src/space-computers.ts', 'packages/shared/src/space-computers-old.ts'],
  ['apps/server/src/startup/space-computers.ts', 'apps/server/src/startup/space-computer.ts'],
  // W15 (Security's S4 on #6192): the hand-over that signs a remote run's rules, the hub's key
  // audit, the steps run once the server listens, and a background copy's deadline.
  [
    'apps/server/src/startup/computers/remote-hand-over.ts',
    'apps/server/src/startup/computers/remote-task-frame.ts',
  ],
  ['apps/server/src/startup/hub/key-audit.ts', 'apps/server/src/startup/hub/key-audits.ts'],
  // W19: the pause that stops a computer's runs and marks it unhealthy, and the config notice.
  [
    'apps/server/src/startup/computers/remote-pauses.ts',
    'apps/server/src/startup/computers/remote-pause.ts',
  ],
  [
    'apps/server/src/startup/steps/after-listen.ts',
    'apps/server/src/startup/steps/before-listen.ts',
  ],
  ['apps/server/src/config/background-deadline.ts', 'apps/server/src/config/deadline.ts'],
  // DOR-5484 (C10-3): the tools port (its tool source is under startup/agent-tool-reach/).
  [
    'apps/server/src/services/tools-port/run-of-call.ts',
    'apps/server/src/services/tools-ports/index.ts',
  ],
  // DOR-5484 (C10-4): the loopback listener, now calling DorkOS tools through the port.
  [
    'apps/server/src/services/runtimes/connector-mcp/agent-runtime-server.ts',
    'apps/server/src/services/runtimes/connector-mcps/agent-runtime-server.ts',
  ],
  // DOR-5484 (C10-5): where each runtime is handed the DorkOS tool server.
  [
    'apps/server/src/services/runtimes/opencode/mcp/mcp-manager.ts',
    'apps/server/src/services/runtimes/opencode/mcps/mcp-manager.ts',
  ],
  [
    'apps/server/src/services/runtimes/doe/mcp.ts',
    'apps/server/src/services/runtimes/doe/mcp-old.ts',
  ],
  [
    'apps/server/src/services/runtimes/shared/dorkos-mcp-injection.ts',
    'apps/server/src/services/runtimes/shared/dorkos-mcp-injections.ts',
  ],
  [
    'apps/server/src/services/runtimes/connector-tools.ts',
    'apps/server/src/services/runtimes/connector-tools-old.ts',
  ],
  [
    'apps/server/src/startup/computer-mcp-bridge.ts',
    'apps/server/src/startup/computer-mcp-bridges.ts',
  ],
  // DOR-5484 (C10-1): the tools port's contract and what a computer reports.
  ['packages/shared/src/tools-port.ts', 'packages/shared/src/tools-ports.ts'],
  ['packages/shared/src/computer-records.ts', 'packages/shared/src/computer-record.ts'],
  // DOR-5152 (C13-1): the record kinds' schemas, and the space side's writers that decide
  // whether a computer's record is accepted.
  ['packages/shared/src/computer-records/base.ts', 'packages/shared/src/computer-record/base.ts'],
  [
    'apps/server/src/services/runs/records/index.ts',
    'apps/server/src/services/run/records/index.ts',
  ],
  // DOR-5292 (W14-1): the receiver that writes another computer's reports once, with the one
  // place a remote run's owner is built and compared (`wire-receipts/remote-owner.ts`).
  [
    'apps/server/src/services/runs/wire-receipts/wire-receiver.ts',
    'apps/server/src/services/run/wire-receipts/wire-receiver.ts',
  ],
  // DOR-5291 (W12): the home's server for an agent computer's DorkOS tool calls, which reads
  // whether the owner linked the computer and mints the proof the gate decides on.
  [
    'apps/server/src/startup/wire-tools/wire-tools-server.ts',
    'apps/server/src/startup/wire-tool/wire-tools-server.ts',
  ],
  // DOR-5152 (C13-2): the re-key writer that decides from the space's data whether a re-key's
  // destination is free, the computer's re-key that keeps its own checks, the shared
  // started-by and touch shapes, and the boot step that hands the writer its reads.
  [
    'apps/server/src/services/conversations/chat-origin/chat-rekey.ts',
    'apps/server/src/services/conversation/chat-origin/chat-rekey.ts',
  ],
  [
    'apps/server/src/services/session/recovery/rekey-metadata.ts',
    'apps/server/src/services/session/recovery/rekey-metadatas.ts',
  ],
  ['packages/shared/src/chat-origin.ts', 'packages/shared/src/chat-origins.ts'],
  // The boot step that hands the re-key writer the space's reads (C13-2, Security S-2).
  ['apps/server/src/startup/space-views.ts', 'apps/server/src/startup/space-view.ts'],
  // DOR-5152 (C13, D3): the one way turn code reports a record, and the slot it goes to.
  [
    'apps/server/src/services/core/record-producer/record-producer.ts',
    'apps/server/src/services/core/record-producers/record-producer.ts',
  ],
  // DOR-5150 (G8b PR 4, Security's Q5): the rooms' manage folder, whose room authority callers
  // now hand the caller's viewer to the owner-only checks.
  [
    'apps/server/src/services/rooms/manage/room-updates.ts',
    'apps/server/src/services/rooms/managed/room-updates.ts',
  ],
  // DOR-5152 (C13-3): the run-lifecycle emitter, which wakes a failed run's agent only when the
  // run is positively unmarked (Security M6, DOR-3036).
  [
    'apps/server/src/services/notifications/emitters/run-lifecycle.ts',
    'apps/server/src/services/notifications/emitters/run-lifecycles.ts',
  ],
  // DOR-5152 (C13-5): the boot step that hands the record writers their mark, seat and config
  // ports and the producers their record keys, and the carried level's writer (M5, M3).
  [
    'apps/server/src/startup/records/record-ports.ts',
    'apps/server/src/startup/record/record-ports.ts',
  ],
  [
    'apps/server/src/services/conversations/chat-origin/carried-level.ts',
    'apps/server/src/services/conversation/chat-origin/carried-level.ts',
  ],
  // DOR-5152 (C13-3, Security's read): the space side's notice port, which renders a computer's
  // notice from its own registry and names an agent only from Mesh.
  [
    'apps/server/src/services/notifications/computer-records/notice-port.ts',
    'apps/server/src/services/notifications/computer-record/notice-port.ts',
  ],
  // DOR-5170 (W6): a Mac as the home, its pipes' listeners and key, what classes a request as
  // this computer, and this server's role, which the agent computer's dial gate reads.
  [
    'apps/server/src/services/core/mac-home/pipe-listener.ts',
    'apps/server/src/services/core/mac-homes/pipe-listener.ts',
  ],
  ['apps/server/src/startup/mac-home/mac-home.ts', 'apps/server/src/startup/mac-homes/mac-home.ts'],
  ['apps/server/src/lib/request-classifier.ts', 'apps/server/src/lib/request-classifiers.ts'],
  ['apps/server/src/lib/server-role.ts', 'apps/server/src/lib/server-roles.ts'],
  // DOR-5405 (PS2): the copy maker decides which files of a folder a published page may hold,
  // its protected-files check is handed in at startup, and its limits are config.
  [
    'apps/server/src/services/publishing-copy/walk-folder.ts',
    'apps/server/src/services/publishing-copies/walk-folder.ts',
  ],
  [
    'apps/server/src/startup/publishing/publishing-copy.ts',
    'apps/server/src/startup/publishing/publishing-copy-old.ts',
  ],
  [
    'packages/shared/src/config-schema/publishing.ts',
    'packages/shared/src/config-schema/publishing-old.ts',
  ],
];
for (const [match, miss] of additions) {
  test(`new trust path and rename: ${match}`, () => {
    assert.ok(touchesSecurity([{ filename: match }], reference));
    assert.ok(
      touchesSecurity([{ filename: 'docs/moved.md', previous_filename: match }], reference)
    );
    assert.equal(touchesSecurity([{ filename: miss }], reference), false, miss);
    // The coordinator uses POSIX ERE; keep its engine aligned with JavaScript.
    const shell = spawnSync('grep', ['-E', reference], {
      input: `${match.normalize('NFKC').toLowerCase()}\n${miss.normalize('NFKC').toLowerCase()}\n`,
      encoding: 'utf8',
    });
    assert.equal(shell.status, 0, shell.stderr);
    assert.equal(shell.stdout, `${match.normalize('NFKC').toLowerCase()}\n`);
  });
}

// DOR-3678: core/operator is where agents' permissions are written (config_patch,
// update_agent_boundaries, the write policies, guarded paths, operator-only rules), so
// it is a security path and a P0 one. Each match is a real file; each miss stays out.
for (const [match, miss] of [
  [
    'apps/server/src/services/core/operator/config-patch.ts',
    'apps/server/src/services/core/operators/config-patch.ts',
  ],
  [
    'apps/server/src/services/core/operator/agent-write-policy.ts',
    'apps/server/src/services/core/operator-notes/agent-write-policy.ts',
  ],
  [
    'apps/server/src/services/core/operator/guarded-paths.ts',
    'apps/server/src/services/operator/guarded-paths.ts',
  ],
  [
    'apps/server/src/services/core/operator/operator-only-refusal.ts',
    'apps/client/src/services/core/operator/operator-only-refusal.ts',
  ],
]) {
  test(`core/operator is on both lists: ${match}`, () => {
    assert.ok(existsSync(resolve(root, match)), `${match} no longer exists`);
    const deep = securityDeepPathPattern();
    for (const pattern of [reference, deep]) {
      assert.ok(
        touchesSecurity([{ filename: match }], pattern),
        pattern === deep ? 'deep' : 'main'
      );
      assert.ok(
        touchesSecurity([{ filename: 'docs/moved.md', previous_filename: match }], pattern)
      );
      assert.equal(touchesSecurity([{ filename: miss }], pattern), false, miss);
    }
  });
}

// DOR-3678: the other server folders no pattern matched, as Security ruled them
// (#dorkos, 2026-11-02 17:25Z). `deep` is whether the folder is also a P0 path. Each
// match is a real file; its look-alike stays off both lists.
const S = 'apps/server/src/services';
for (const [match, miss, deep] of [
  [`${S}/core/lan-access/lan-trust.ts`, `${S}/core/lan-accessx/lan-trust.ts`, true],
  [`${S}/core/hub/hub-sign-in.ts`, `${S}/core/hubs/hub-sign-in.ts`, true],
  [`${S}/core/server-role/role-checks.ts`, `${S}/core/server-roles/role-checks.ts`, true],
  [`${S}/core/safe-defaults/default-verdicts.ts`, `${S}/safe-defaults/default-verdicts.ts`, true],
  [`${S}/core/remote/command-dispatcher.ts`, `${S}/core/remote-notes/command-dispatcher.ts`, true],
  [`${S}/terminal/terminal-manager.ts`, `${S}/terminals/terminal-manager.ts`, true],
  [
    `${S}/core/config/protected/protected-state.ts`,
    `${S}/core/configs/protected/protected-state.ts`,
    true,
  ],
  [`${S}/core/config/backups.ts`, `${S}/core/configs/backups.ts`, true],
  [`${S}/core/secret-file-scan/scan-folder.ts`, `${S}/core/secret-file-scans/scan-folder.ts`, true],
  [`${S}/core/hub-relay/link-codes.ts`, `${S}/core/hub-relays/link-codes.ts`, false],
  [`${S}/core/cloud/credits-inference.ts`, `${S}/core/cloudy/credits-inference.ts`, false],
  [`${S}/core/sign-in-landing/sign-in-landings.ts`, `${S}/core/sign-in-landings/x.ts`, false],
  [`${S}/memory/registry.ts`, `${S}/memoryx/registry.ts`, false],
  [`${S}/marketplace/package-fetcher.ts`, `${S}/marketplaces/package-fetcher.ts`, false],
  [`${S}/marketplace-mcp/tool-install.ts`, `${S}/marketplace-mcpx/tool-install.ts`, false],
  [`${S}/core-extensions/ensure-core-extensions.ts`, `${S}/core-extension/x.ts`, false],
  [`${S}/mcp-apps/mcp-app-resource-service.ts`, `${S}/mcp-app/mcp-app-resource-service.ts`, false],
  // The capability doors on the front-door side (DOR-4978): chat from the web, runtime setup reads.
  [
    `${S}/core/session-relay-doors/session-relay-capabilities.ts`,
    `${S}/core/session-relay-door/x.ts`,
    false,
  ],
  [`${S}/core/runtime-doors/runtime-read-capabilities.ts`, `${S}/core/runtime-door/x.ts`, false],
  // The chat reads on the capability mount (DOR-4978): who may read a chat.
  [`${S}/session/reads/session-read-capabilities.ts`, `${S}/session/readers/x.ts`, false],
  // A canvas document's reads on the capability mount (DOR-5595): who a caller is to a document.
  [
    `${S}/canvas/doc-channel/doors/doc-read-capabilities.ts`,
    `${S}/canvas/doc-channel/doorsx/a.ts`,
    false,
  ],
  // C2's new kernel homes (DOR-5303): code moved out of covered folders stays covered.
  [`${S}/core/child-bundle/child-bundle.ts`, `${S}/core/child-bundles/child-bundle.ts`, false],
  [`${S}/core/room-turn-ref/room-turn-ref.ts`, `${S}/core/room-turn-refs/room-turn-ref.ts`, false],
  [`${S}/core/skills-ledger/skill-plugin-roots.ts`, `${S}/core/skills-ledgers/x.ts`, false],
  [`${S}/core/room-conventions/room-conventions-block.ts`, `${S}/core/room-convention/x.ts`, true],
  [
    `${S}/core/room-worktree-name/room-worktree-name.ts`,
    `${S}/core/room-worktree-names/x.ts`,
    true,
  ],
  // C3's kernel home (DOR-5403): the Connections lease types left services/connectors/.
  [
    `${S}/core/connections-lease/runtime-principal-port.ts`,
    `${S}/core/connections-leases/x.ts`,
    false,
  ],
  // C9a's kernel homes (DOR-5482): the agent tool kit and the tool names left runtimes/.
  [`${S}/core/agent-tool-kit/agent-tool-kit.ts`, `${S}/core/agent-tool-kits/x.ts`, false],
  [`${S}/core/tool-names/tool-names.ts`, `${S}/core/tool-name/x.ts`, false],
  // C6 (DOR-5272): the person gate, which hands core/auth's checks to the computer side.
  [`${S}/core/person-gate/person-gate.ts`, `${S}/core/person-gates/person-gate.ts`, true],
  // C15 (§5.11): the browser seat's room writes left ui-control.ts for the rooms' inner calls.
  [`${S}/rooms/seat/seat-room-caller.ts`, `${S}/rooms/seats/x.ts`, false],
  // C15 kit (W13): get_session_count's kit tool, which a kit runner runs on the computer.
  [
    `${S}/session/running-chats/chat-count-kit-tool.ts`,
    `${S}/session/running-chats/chat-count-kit-tools.ts`,
    false,
  ],
  // C15 (§5.11): the canvas's inner reads, and the browser-seat files that call them.
  [`${S}/canvas/seat/session-document-capability.ts`, `${S}/canvas/seats/x.ts`, false],
  [
    `${S}/session/browser-seat/room-canvas-write.ts`,
    `${S}/session/browser-seat/handlers.ts`,
    false,
  ],
  [
    `${S}/session/browser-seat/read-canvas-document.ts`,
    `${S}/session/browser-seat/read-canvas-documents.ts`,
    false,
  ],
  [
    `${S}/session/browser-seat/ui-state-report.ts`,
    `${S}/session/browser-seat/ui-state-fold.ts`,
    false,
  ],
]) {
  test(`${match.slice(S.length + 1)} is on the main list${deep ? ' and the deep list' : ' only'}`, () => {
    assert.ok(existsSync(resolve(root, match)), `${match} no longer exists`);
    const deepPattern = securityDeepPathPattern();
    assert.ok(touchesSecurity([{ filename: match }], reference), 'main');
    assert.ok(
      touchesSecurity([{ filename: 'docs/moved.md', previous_filename: match }], reference)
    );
    assert.equal(touchesSecurity([{ filename: match }], deepPattern), deep, 'deep');
    assert.equal(touchesSecurity([{ filename: miss }], reference), false, miss);
    assert.equal(touchesSecurity([{ filename: miss }], deepPattern), false, miss);
  });
}

// C6 (DOR-5272): the startup file that composes the person gate from core/auth is on
// both lists, by name; a look-alike stays off.
for (const [match, miss] of [
  ['apps/server/src/startup/person-gate.ts', 'apps/server/src/startup/person-gates.ts'],
  ['apps/server/src/startup/person-gate.ts', 'apps/server/src/startup/steps/person-gate.ts'],
]) {
  test(`${match} is on the main and deep lists (not ${miss})`, () => {
    assert.ok(existsSync(resolve(root, match)), `${match} no longer exists`);
    const deep = securityDeepPathPattern();
    for (const pattern of [reference, deep]) {
      assert.ok(
        touchesSecurity([{ filename: match }], pattern),
        pattern === deep ? 'deep' : 'main'
      );
      assert.ok(
        touchesSecurity([{ filename: 'docs/moved.md', previous_filename: match }], pattern)
      );
      assert.equal(touchesSecurity([{ filename: miss }], pattern), false, miss);
    }
  });
}

// C2's and C3's shared homes (DOR-5303, DOR-5403): main list only.
for (const [match, miss] of [
  ['packages/shared/src/chat-client-id.ts', 'packages/shared/src/chat-client-ids.ts'],
  ['packages/shared/src/heartbeat-schemas.ts', 'packages/shared/src/heartbeat-schema.ts'],
  ['packages/shared/src/room-attachment-paths.ts', 'packages/shared/src/room-attachment-path.ts'],
  // C3 (DOR-5403): the Connections lease's plain values left services/connectors/.
  ['packages/shared/src/connections-lease.ts', 'packages/shared/src/connections-leases.ts'],
  // The caller-bar labels (DOR-4978): who a person-bar caller is shown as, and the bars' declarations.
  ['packages/shared/src/activity-schemas.ts', 'packages/shared/src/activity-schema.ts'],
  ['packages/shared/src/capabilities.ts', 'packages/shared/src/capabilities-extra.ts'],
  // C4 (DOR-5444): the test-mode scenario world and its stand-in cloud link left runtimes/test-mode/.
  [
    'apps/server/src/startup/test-composition/fake-cloud-link.ts',
    'apps/server/src/startup/test-compositions/fake-cloud-link.ts',
  ],
  // DOR-4931: the secret files (host key, extension secrets) left @dorkos/shared for the server's lib/.
  [
    'apps/server/src/lib/secret-store/secret-file.ts',
    'apps/server/src/lib/secret-stores/secret-file.ts',
  ],
  [
    'apps/server/src/lib/secret-store/extension-secrets.ts',
    'apps/server/src/lib/secret-store-notes/extension-secrets.ts',
  ],
  // The one rule for what widens a chat route (DOR-4978, A1 ruling R6).
  [
    'apps/server/src/lib/relay/chat-route-widening.ts',
    'apps/server/src/lib/relayx/chat-route-widening.ts',
  ],
  // C5 (DOR-5457): visibility homes. Who sees which chats.
  [
    'apps/server/src/services/session/catalog/session-list-space-view.ts',
    'apps/server/src/services/session/catalog/session-list-space-views.ts',
  ],
  [
    'apps/server/src/services/session/chat-rows/chat-rows-port.ts',
    'apps/server/src/services/session/chat-rowsx/chat-rows-port.ts',
  ],
  // C14 (DOR-5459): the asks port. What a consent card asks and how a yes is
  // keyed and bound, and the slots the computer side asks through.
  ['packages/shared/src/computer-asks.ts', 'packages/shared/src/computer-asks-old.ts'],
  ['packages/shared/src/approval-text.ts', 'packages/shared/src/approval-texts.ts'],
  ['packages/shared/src/consent-entries.ts', 'packages/shared/src/consent-entries-old.ts'],
  ['packages/shared/src/folder-allows-card.ts', 'packages/shared/src/folder-allows-cards.ts'],
  ['apps/server/src/startup/computer-asks.ts', 'apps/server/src/startup/computer-asks-old.ts'],
  [
    'apps/server/src/services/runtimes/computer-asks.ts',
    'apps/server/src/services/runtimesx/computer-asks.ts',
  ],
  [
    'apps/server/src/services/harness/computer-asks.ts',
    'apps/server/src/services/harnessx/computer-asks.ts',
  ],
  [
    'apps/server/src/services/core/approvals/computer-asks/consent-config.ts',
    'apps/server/src/services/core/approvalsx/computer-asks/consent-config.ts',
  ],
  // C14 (DOR-5459): the CLI verbs that write or show consent, and the store they write through.
  ['packages/cli/src/consent-config-store.ts', 'packages/cli/src/consent-config-stores.ts'],
  ['packages/cli/src/harness-consent.ts', 'packages/cli/src/harness-consent.test.ts'],
  ['packages/cli/src/harness-sync-command.ts', 'packages/cli/src/harnessx-sync-command.ts'],
  ['packages/cli/src/harness-global-command.ts', 'packages/cli/src/lib/harness-global-command.ts'],
  ['packages/cli/src/harness-adopt-command.ts', 'packages/cli/src/harness_adopt-command.ts'],
  ['packages/cli/src/harness-hooks-command.ts', 'packages/cli/src/harness-hooks-command.tsx'],
  // C18 (DOR-5462): the agent facts port. Whose home a folder is, where an agent may
  // work and git may run, and the token a launch hands the agent, through the slots
  // the computer side reads and the startup step that fills them.
  ['packages/shared/src/agent-facts.ts', 'packages/shared/src/agent-facts-old.ts'],
  ['apps/server/src/startup/agent-facts.ts', 'apps/server/src/startup/agent-facts-old.ts'],
  [
    'apps/server/src/services/runtimes/agent-facts.ts',
    'apps/server/src/services/runtimesx/agent-facts.ts',
  ],
  [
    'apps/server/src/services/session/turn-port/agent-facts.ts',
    'apps/server/src/services/session/turn-portx/agent-facts.ts',
  ],
  ['apps/server/src/services/diff/agent-facts.ts', 'apps/server/src/services/diffx/agent-facts.ts'],
  [
    'apps/server/src/services/harness/agent-facts.ts',
    'apps/server/src/services/harness/agent-facts-old.ts',
  ],
  // C18 (DOR-5462): moved out of services/marketplace/, which the list holds.
  [
    'apps/server/src/services/harness/marketplace-repo-key.ts',
    'apps/server/src/services/harness/marketplace-repo-keys.ts',
  ],
  // C18 (DOR-5462), at Security's ask: the step that hands the turn-context record the
  // local /mcp token to sweep for, and the record's install that takes it.
  [
    'apps/server/src/startup/steps/core-stores.ts',
    'apps/server/src/startup/steps/core-stores-old.ts',
  ],
  [
    'apps/server/src/services/session/turn-context/index.ts',
    'apps/server/src/services/session/turn-context/record-turn-context.ts',
  ],
  // C18 (DOR-5462): git status holds git's kill switch for the files directly in core/.
  [
    'apps/server/src/services/core/git-status.ts',
    'apps/server/src/services/core/git-status-old.ts',
  ],
  // The bars in lib/ every door asks (DOR-4978, Security t1j): who the caller is, and who may
  // make an account decision. Each file by name; a look-alike stays off.
  ['apps/server/src/lib/caller-authority.ts', 'apps/server/src/lib/caller-authority-extra.ts'],
  ['apps/server/src/lib/caller-principal.ts', 'apps/server/src/lib/caller-principals.ts'],
  ['apps/server/src/lib/file-route-guards.ts', 'apps/server/src/lib/file-route-guard.ts'],
  [
    'apps/server/src/lib/person-without-session.ts',
    'apps/server/src/lib/person-without-sessions.ts',
  ],
  [
    'apps/server/src/lib/http/account-decision-bar.ts',
    'apps/server/src/lib/http/account-decision-bars.ts',
  ],
  ['apps/server/src/lib/http/own-origin-write.ts', 'apps/server/src/lib/http/own-origin-writes.ts'],
  ['apps/server/src/lib/http/person-bar.ts', 'apps/server/src/lib/http/person-bars.ts'],
  // Security's pending paths (t2d, 2026-11-29): the approval card's words, the browser viewer's
  // person, two shared shapes the person surfaces read, every drizzle folder, the agents' view
  // of DorkOS's areas, the Auto-mode classifier's context, and the effects that start turns.
  [
    'apps/server/src/startup/describe-approval-capability.ts',
    'apps/server/src/startup/describe-approval-capabilities.ts',
  ],
  [
    'apps/server/src/services/session/browser-viewers/viewer-person.ts',
    'apps/server/src/services/session/browser-viewers/viewer-persons.ts',
  ],
  ['packages/shared/src/signed-in-devices.ts', 'packages/shared/src/signed-in-device.ts'],
  ['packages/shared/src/canvas-doc-routes.ts', 'packages/shared/src/canvas-doc-route.ts'],
  ['apps/site/drizzle/0000_silly_magik.sql', 'apps/site/drizzles/0000_silly_magik.sql'],
  [
    'apps/server/src/services/runtimes/shared/awareness/dorkos-areas.ts',
    'apps/server/src/services/runtimes/shared/awareness-old/dorkos-areas.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/messaging/classifier-context.ts',
    'apps/server/src/services/runtimes/claude-code/messaging/classifier-contexts.ts',
  ],
  ['apps/server/src/services/runs/admission.ts', 'apps/server/src/services/runsx/admission.ts'],
  // DOR-5190 / DOR-3591: the files that decide which account an agent may be put on (Security, 2026-11-30).
  [
    'apps/server/src/services/core/usage/account-ranking.ts',
    'apps/server/src/services/core/usage/account-rankings.ts',
  ],
  [
    'apps/server/src/services/core/usage/runtime-accounts.ts',
    'apps/server/src/services/core/usage/runtime-accounts-view.ts',
  ],
  [
    'apps/server/src/services/core/usage/account-eligibility.ts',
    'apps/server/src/services/core/usage/account-eligibility-copy.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/credits-root.ts',
    'apps/server/src/services/runtimes/claude-code/credits-roots.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/claude-config-dir.ts',
    'apps/server/src/services/runtimes/claude-code/claude-config-dirs.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/accounts/account-login-metadata.ts',
    'apps/server/src/services/runtimes/claude-code/accounts/account-login-metadatax.ts',
  ],
  [
    'apps/server/src/services/health/account-signin-policy.ts',
    'apps/server/src/services/health/account-signin-policies.ts',
  ],
  ['packages/shared/src/turn-account.ts', 'packages/shared/src/turn-accounts.ts'],
  ['apps/server/src/startup/turn-account-facts.ts', 'apps/server/src/startup/turn-account-fact.ts'],
  [
    'apps/server/src/services/runs/effects/effect-store.ts',
    'apps/server/src/services/runs-old/effects/effect-store.ts',
  ],
  [
    'apps/server/src/services/session/turn-port/computer-turn-port.ts',
    'apps/server/src/services/session/turn-ports/computer-turn-port.ts',
  ],
  [
    'apps/server/src/services/rooms/room-turn-runner.ts',
    'apps/server/src/services/rooms/room-turn-runners.ts',
  ],
  // The capabilities step's split-out wiring (#4736): every file in the folder.
  [
    'apps/server/src/startup/steps/capability-wiring/mcp-capability-deps.ts',
    'apps/server/src/startup/steps/capability-wirings/mcp-capability-deps.ts',
  ],
  // The room turn door (DOR-5470, #4710): every file in the folder.
  [
    'apps/server/src/services/rooms/turn-door/door.ts',
    'apps/server/src/services/rooms/turn-doors/door.ts',
  ],
  // C9a (DOR-5482): what the tasks tools reach, wired at boot, in the reach folder since C9b-3.
  [
    'apps/server/src/startup/agent-tool-reach/task-tool-reach.ts',
    'apps/server/src/startup/task-tool-reach.ts',
  ],
  [
    'apps/server/src/startup/member-directory.ts',
    'apps/server/src/startup/member-directory-old.ts',
  ],
  // C9b (DOR-5483): what every converted tool group reaches, wired at boot, one folder.
  [
    'apps/server/src/startup/agent-tool-reach/core-tool-reach.ts',
    'apps/server/src/startup/agent-tool-reaches/core-tool-reach.ts',
  ],
  // Owner-scoped session locations and person draft settings, moved out of routes/ (DOR-4923).
  [
    'apps/server/src/services/core/runtime-seam/session-location-store.ts',
    'apps/server/src/services/core/runtime-seam/session-location-stores.ts',
  ],
  [
    'apps/server/src/services/core/runtime-seam/person-draft-settings.ts',
    'apps/server/src/services/core/runtime-seam/person-draft-setting.ts',
  ],
  // Which chat a report reaches, and the turn windows, frames and ceiling around helper turns (DOR-3753, DOR-2698, DOR-2829).
  [
    'apps/server/src/services/rooms/handoff/outbox/report-outbox-store.ts',
    'apps/server/src/services/rooms/handoffs/outbox/report-outbox-store.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/warm-ceiling.ts',
    'apps/server/src/services/runtimes/claude-code/warm-ceilings.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/persistent-dispatch.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/persistent-dispatches.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/dispatch/asks-between-turns.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/dispatch/ask-between-turns.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/session-turn-windows.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/session-turn-window.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/frames/frame-kinds.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/frame/frame-kinds.ts',
  ],
  [
    'apps/server/src/services/session/runtime-turns/runtime-turn.ts',
    'apps/server/src/services/session/runtime-turn/runtime-turn.ts',
  ],
  ['apps/server/src/services/core/mcp-server.ts', 'apps/server/src/services/core/mcp-servers.ts'],
  // The owner-checks ratchet: its rule, its classed baseline and its checker (DOR-5331).
  ['apps/server/eslint-rules/owner-checks.js', 'apps/server/eslint-rules/owner-checks.jsx'],
  [
    'apps/server/eslint-rules/owner-checks.baseline.json',
    'apps/server/eslint-rules/owner-checks.baseline.json.bak',
  ],
  ['scripts/owner-checks/check-owner-checks.ts', 'scripts/owner-check/check-owner-checks.ts'],
  // The ratchet registry and runner: dropping the entry turns the ratchet off (DOR-5331).
  ['scripts/ratchets/registry.ts', 'scripts/ratchets/registry.tsx'],
  ['scripts/ratchets/ratchet.ts', 'scripts/ratchets/ratchets.ts'],
  // Who the owner is for rooms, and the room turn labelled as the person's (DOR-5331).
  [
    'apps/server/src/services/rooms/author-registry.ts',
    'apps/server/src/services/rooms/author-registry.tsx',
  ],
  [
    'apps/server/src/services/rooms/operator-author.ts',
    'apps/server/src/services/rooms/operator-authors.ts',
  ],
  [
    'apps/server/src/services/rooms/room-trigger/turn-starter.ts',
    'apps/server/src/services/rooms/room-trigger/turn-starters.ts',
  ],
  // The room caller functions, which map the member directory's answer back (G4, DOR-5334).
  [
    'apps/server/src/services/rooms/service/room-caller-author.ts',
    'apps/server/src/services/rooms/service-notes/room-caller-authors.ts',
  ],
  // What agents may write on an agent computer, and the wiring of the caller bars' ports (#4656, #4649).
  [
    'apps/server/src/services/core/agent-computer/agent-writes.ts',
    'apps/server/src/services/core/agent-computers/agent-writes.ts',
  ],
  [
    'apps/server/src/services/core/agent-computer/hub-owned.ts',
    'apps/server/src/services/core/agent-computers/hub-owned.ts',
  ],
  ['apps/server/src/startup/steps/capabilities.ts', 'apps/server/src/startup/steps/capability.ts'],
  // Child environments, the project dotenv allow list, per-frame event rights and their censuses (DOR-5481, DOR-4986).
  ['packages/shared/src/child-environment.ts', 'packages/shared/src/child-environments.ts'],
  ['packages/shared/src/project-environment.ts', 'packages/shared/src/project-environments.ts'],
  ['packages/cli/src/lib/project-env.ts', 'packages/cli/src/lib/project-envs.ts'],
  ['packages/cli/src/env.ts', 'packages/cli/src/envs.ts'],
  [
    'apps/server/src/services/runtimes/shared/runtime-environment.ts',
    'apps/server/src/services/runtimes/shared/runtime-environments.ts',
  ],
  [
    'apps/server/src/services/runtimes/shared/runtime-environment-config.ts',
    'apps/server/src/services/runtimes/shared/runtime-environment-configs.ts',
  ],
  [
    'apps/server/src/lib/event-stream/global-event-frames.ts',
    'apps/server/src/lib/event-stream/global-event-frame.ts',
  ],
  [
    'apps/server/src/services/session/catalog/session-list-broadcaster.ts',
    'apps/server/src/services/session/catalog/session-list-broadcasters.ts',
  ],
  [
    'apps/server/src/services/core/agent-templates/template-downloader.ts',
    'apps/server/src/services/core/agent-templates/template-downloaders.ts',
  ],
  [
    'apps/server/src/services/core/credential-provider.ts',
    'apps/server/src/services/core/credential-providers.ts',
  ],
  [
    'apps/server/src/__tests__/child-env-census.test.ts',
    'apps/server/src/__tests__/child-env-censuses.test.ts',
  ],
  [
    'apps/server/src/__tests__/child-env-census.json',
    'apps/server/src/__tests__/child-env-census.jsonc',
  ],
  ['apps/server/src/__tests__/child-env-scan.ts', 'apps/server/src/__tests__/child-env-scans.ts'],
  [
    'apps/server/src/__tests__/git-token-kinds.test.ts',
    'apps/server/src/__tests__/git-token-kind.test.ts',
  ],
  [
    'apps/server/src/__tests__/person-bar-census.test.ts',
    'apps/server/src/__tests__/person-bar-censuses.test.ts',
  ],
  [
    'packages/cli/src/lib/__tests__/project-env-census.test.ts',
    'packages/cli/src/lib/__tests__/project-env-censuses.test.ts',
  ],
  [
    'apps/server/src/services/runtimes/shared/__tests__/runtime-launch-census.test.ts',
    'apps/server/src/services/runtimes/shared/__tests__/runtime-launch-censuses.test.ts',
  ],
  // A continuation's carried start and identity, and the turn port's start contract (Security on #4653).
  [
    'apps/server/src/services/runs/recovery/continue-after-restart.ts',
    'apps/server/src/services/run/recovery/continue-after-restart.ts',
  ],
  [
    'apps/server/src/services/runs/effects/start-payload.ts',
    'apps/server/src/services/run/effects/start-payload.ts',
  ],
  ['packages/shared/src/turn-port.ts', 'packages/shared/src/turn-ports.ts'],
  [
    'apps/server/src/services/session/turn-port/computer-turn-port.ts',
    'apps/server/src/services/session/turnport/computer-turn-port.ts',
  ],
  [
    'apps/server/src/services/runtimes/opencode/messaging/compaction-model.ts',
    'apps/server/src/services/runtimes/opencode/messaging/compaction-models.ts',
  ],
  // The conversation folders (C7, DOR-5233): chat messages, a protected source's acceptance
  // service, which rechecks authority right before its run starts, and work claims.
  [
    'apps/server/src/services/conversations/private-messages/acceptance.ts',
    'apps/server/src/services/conversations-x/private-messages/acceptance.ts',
  ],
  [
    'apps/server/src/services/conversations/private-messages/protected-starts.ts',
    'apps/server/src/services/session/private-messages/protected-starts.ts',
  ],
  [
    'apps/server/src/services/conversations/chat-messages/chat-message-service.ts',
    'apps/server/src/services/session/chat-messages/chat-message-service.ts',
  ],
  // The mini apps that ship with DorkOS and run as core, with no approval card; PR Watcher
  // and Linear Loop hold a person's connection (DOR-5172).
  [
    'apps/server/src/core-extensions/pr-watcher/server.ts',
    'apps/server/src/core-extension/pr-watcher/server.ts',
  ],
  [
    'apps/server/src/core-extensions/linear-issues/server.ts',
    'apps/client/src/core-extensions/linear-issues/server.ts',
  ],
]) {
  test(`${match} is on the main list only`, () => {
    assert.ok(existsSync(resolve(root, match)), `${match} no longer exists`);
    assert.ok(touchesSecurity([{ filename: match }], reference), 'main');
    assert.equal(touchesSecurity([{ filename: match }], securityDeepPathPattern()), false, 'deep');
    assert.equal(touchesSecurity([{ filename: miss }], reference), false, miss);
  });
}

// Keep this fixture byte-for-byte aligned with marketplace S3b (PR #121).
const variantBytes = readFileSync(
  new URL('../../scripts/fixtures/security-path-variants.json', import.meta.url)
);
const variants = JSON.parse(variantBytes.toString('utf8'));
test('shared spelling fixture retains the pinned marketplace blob', () => {
  assert.equal(
    createHash('sha1').update(`blob ${variantBytes.length}\0`).update(variantBytes).digest('hex'),
    '32a042ddddc493f52f51883832b031c05f92a430'
  );
});
for (const path of variants.match) {
  test(`shared security spelling and rename: ${path}`, () => {
    assert.equal(touchesSecurity([{ filename: path }], reference), true);
    assert.equal(
      touchesSecurity([{ filename: 'docs/moved.md', previous_filename: path }], reference),
      true
    );
  });
}
for (const path of variants.noMatch) {
  test(`shared nonsecurity spelling: ${path}`, () => {
    assert.equal(touchesSecurity([{ filename: path }], reference), false);
  });
}
test('configured patterns are Unicode case-insensitive too', () => {
  const pattern = '^Private/SignIn\\.json$';
  assert.equal(touchesSecurity([{ filename: 'private/SIGNIN.json' }], pattern), true);
  assert.equal(
    touchesSecurity(
      [{ filename: 'docs/moved.md', previous_filename: 'PRIVATE/signin.json' }],
      pattern
    ),
    true
  );
  assert.equal(touchesSecurity([{ filename: 'private/signin.jsonx' }], pattern), false);
});
test('full folding adds sharp-s matches for configured patterns', () => {
  assert.equal(touchesSecurity([{ filename: 'private/Straße' }], '^private/strasse$'), true);
  assert.equal(touchesSecurity([{ filename: 'private/ẞ' }], '^private/ss$'), true);
});
test('normalization only adds matches and preserves regex syntax', () => {
  assert.equal(touchesSecurity([{ filename: 'name／literal' }], '^name／literal$'), true);
  assert.equal(touchesSecurity([{ filename: 'Private/File' }], '^Private/\\S+$'), true);
  assert.equal(touchesSecurity([{ filename: 'Private/ ' }], '^Private/\\S+$'), false);
});

for (const [pattern, path, miss] of [
  ['^(?!docs/)', 'DOCS/run.sh', 'docs/run.sh'],
  ['^[^a-z]', 'Secrets/a', 'secrets/a'],
  ['^(?!.*\\.md$)', 'README.MD', 'README.md'],
]) {
  test(`flagless match survives added folding: ${pattern}`, () => {
    assert.equal(new RegExp(pattern).test(path), true);
    assert.equal(new RegExp(pattern, 'iu').test(path), false);
    assert.equal(touchesSecurity([{ filename: path }], pattern), true);
    assert.equal(touchesSecurity([{ filename: miss, previous_filename: path }], pattern), true);
    assert.equal(touchesSecurity([{ filename: miss }], pattern), false);
  });
}
