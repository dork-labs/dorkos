import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPaths } from '../../scripts/security-paths-check.mjs';
import { securityPathPattern, touchesSecurity } from './security-gate.mjs';
const pairs = [
  [
    'apps/server/src/startup/compose/role-policy.ts',
    'apps/server/src/startup/composex/role-policy.ts',
  ],
  ['apps/server/src/harness-boot.ts', 'apps/server/src/harness-bootx.ts'],
  ['apps/server/src/services/core/config-port.ts', 'apps/server/src/services/core/config-portx.ts'],
  [
    'apps/server/src/services/core/config-manager.ts',
    'apps/server/src/services/core/config-managerx.ts',
  ],
  [
    'apps/server/src/services/runtimes/connect/credentials.ts',
    'apps/server/src/services/runtimes/connect/credentialsx.ts',
  ],
  [
    'apps/server/src/services/core/runtime-seam/session-birth-write.ts',
    'apps/server/src/services/core/runtime-seam/session-birth-writex.ts',
  ],
  [
    'apps/server/src/services/core/runtime-seam/bind-session-write.ts',
    'apps/server/src/services/core/runtime-seam/bind-session-writex.ts',
  ],
  [
    'apps/server/src/services/core/runtime-seam/attach-turn-rules.ts',
    'apps/server/src/services/core/runtime-seam/attach-turn-rulesx.ts',
  ],
  [
    'apps/server/src/startup/runtimes/turn-rules-wiring.ts',
    'apps/server/src/startup/runtimes/turn-rules-wiringx.ts',
  ],
  ['packages/shared/src/space-turn-port.ts', 'packages/shared/src/space-turn-portx.ts'],
  [
    'apps/server/src/startup/steps/permissions/local-browser-outside-turn.ts',
    'apps/server/src/startup/steps/permissions/local-browser-outside-turnx.ts',
  ],
  [
    'apps/server/src/services/core/runtime-seam/computer-space-turns.ts',
    'apps/server/src/services/core/runtime-seam/computer-space-turnsx.ts',
  ],
  [
    'apps/server/src/services/core/runtime-seam/decorate-runtime.ts',
    'apps/server/src/services/core/runtime-seam/decorate-runtimex.ts',
  ],
  [
    'apps/server/src/startup/runtimes/space-turn-wiring.ts',
    'apps/server/src/startup/runtimes/space-turn-wiringx.ts',
  ],
  [
    'apps/server/src/startup/register-claude-code-facts.ts',
    'apps/server/src/startup/register-claude-code-factsx.ts',
  ],
  [
    'apps/server/src/startup/runtimes/early-file-checks.ts',
    'apps/server/src/startup/runtimes/early-file-checksx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/session-store.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/session-storex.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/claude-code-runtime.ts',
    'apps/server/src/services/runtimes/claude-code/claude-code-runtimex.ts',
  ],
  [
    'apps/server/src/services/runtimes/doe/doe-runtime.ts',
    'apps/server/src/services/runtimes/doe/doe-runtimex.ts',
  ],
  ['packages/shared/src/early-file-checks.ts', 'packages/shared/src/early-file-checksx.ts'],
  ['packages/shared/src/canvas-commands.ts', 'packages/shared/src/canvas-commandsx.ts'],
  ['packages/shared/src/canvas-source-key.ts', 'packages/shared/src/canvas-source-keyx.ts'],
  [
    'apps/server/src/services/notifications/secret-file-notifications.ts',
    'apps/server/src/services/notifications/secret-file-notificationsx.ts',
  ],
  ['packages/shared/src/account-projects.ts', 'packages/shared/src/account-projectsx.ts'],
  [
    'apps/server/src/services/runtimes/shared/policy/turn-chosen-mode.ts',
    'apps/server/src/services/runtimes/shared/policyx/turn-chosen-mode.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/dispatch/per-turn-state.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/dispatch/per-turn-statex.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/__tests__/words-wait-for-start.test.ts',
    'apps/server/src/services/runtimes/claude-code/__tests__/words-wait-for-startx.test.ts',
  ],
  [
    'apps/server/src/services/runtimes/__tests__/words-after-start.test.ts',
    'apps/server/src/services/runtimes/__tests__/words-after-startx.test.ts',
  ],
  [
    'apps/server/src/services/session/__tests__/turn-start-gate.test.ts',
    'apps/server/src/services/session/__tests__/turn-start-gatex.test.ts',
  ],
  ['packages/shared/src/dispatch-hold.ts', 'packages/shared/src/dispatch-holdx.ts'],
  [
    'apps/server/src/services/runtimes/claude-code/end-sessions.ts',
    'apps/server/src/services/runtimes/claude-code/end-sessionsx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/tracked-spawn.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/tracked-spawnx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/warm-process-ledger.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/warm-process-ledgerx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/messaging/launch/required-launch.ts',
    'apps/server/src/services/runtimes/claude-code/messaging/launch/required-launchx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/messaging/launch/launch-base-options.ts',
    'apps/server/src/services/runtimes/claude-code/messaging/launch/launch-base-optionsx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/turn-bounds.ts',
    'apps/server/src/services/runtimes/claude-code/turn-boundsx.ts',
  ],
  [
    'apps/server/src/services/runtimes/codex/tool-turn/prepared-turn-settings.ts',
    'apps/server/src/services/runtimes/codex/tool-turn/prepared-turn-settingsx.ts',
  ],
  [
    'apps/server/src/services/runtimes/codex/tool-turn/tool-turn-context.ts',
    'apps/server/src/services/runtimes/codex/tool-turn/tool-turn-contextx.ts',
  ],
  [
    'apps/server/src/services/runtimes/doe/tool-turn/context.ts',
    'apps/server/src/services/runtimes/doe/tool-turn/contextx.ts',
  ],
  [
    'apps/server/src/services/runtimes/opencode/tool-turn/context.ts',
    'apps/server/src/services/runtimes/opencode/tool-turn/contextx.ts',
  ],
  [
    'apps/server/src/services/runtimes/doe/execute-turn.ts',
    'apps/server/src/services/runtimes/doe/execute-turnx.ts',
  ],
  ['scripts/computer-entry-imports/x.ts', 'scripts/computer-entry-importsx/x.ts'],
  ['packages/shared/src/turn-start-hooks.ts', 'packages/shared/src/turn-start-hooksx.ts'],
  ['packages/shared/src/mcp-limits.ts', 'packages/shared/src/mcp-limitsx.ts'],
  ['packages/shared/src/secret-text.ts', 'packages/shared/src/secret-textx.ts'],
  [
    'apps/server/src/services/record/activity/runtime-config-activity.ts',
    'apps/server/src/services/record/activity/runtime-config-activityx.ts',
  ],
  ['packages/shared/src/send-policy-schemas.ts', 'packages/shared/src/send-policy-schemasx.ts'],
  [
    'apps/server/src/startup/records/relay-audit-writer.ts',
    'apps/server/src/startup/records/relay-audit-writerx.ts',
  ],
  ['packages/shared/src/package-runtime-state.ts', 'packages/shared/src/package-runtime-statex.ts'],
  ['packages/shared/src/file-digest.ts', 'packages/shared/src/file-digestx.ts'],
  ['packages/shared/src/path-refusal.ts', 'packages/shared/src/path-refusalx.ts'],
  ['packages/shared/src/tree-disclosures.ts', 'packages/shared/src/tree-disclosuresx.ts'],
  ['packages/shared/src/confirmation.ts', 'packages/shared/src/confirmationx.ts'],
  ['packages/shared/src/mcp-auth-evidence.ts', 'packages/shared/src/mcp-auth-evidencex.ts'],
  ['packages/shared/src/merged-holds.ts', 'packages/shared/src/merged-holdsx.ts'],
  [
    'apps/server/src/lib/publishing/publish-url.ts',
    'apps/server/src/lib/publishingx/publish-url.ts',
  ],
  [
    'apps/server/src/services/core/agent-templates/template-gate.ts',
    'apps/server/src/services/core/agent-templates/template-gatex.ts',
  ],
  [
    'apps/server/src/services/core/agent-templates/tree-disclosures.ts',
    'apps/server/src/services/core/agent-templates/tree-disclosuresx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/tool-gate/x.ts',
    'apps/server/src/services/runtimes/claude-code/tool-gatex/x.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/turn-permission.ts',
    'apps/server/src/services/runtimes/claude-code/turn-permissionx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/messaging/interactive-handlers.ts',
    'apps/server/src/services/runtimes/claude-code/messaging/interactive-handlersx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/messaging/launch-resolver.ts',
    'apps/server/src/services/runtimes/claude-code/messaging/launch-resolverx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/messaging/permission-mode-guard.ts',
    'apps/server/src/services/runtimes/claude-code/messaging/permission-mode-guardx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/messaging/turn-context/tasks-tools-context.ts',
    'apps/server/src/services/runtimes/claude-code/messaging/turn-context/tasks-tools-contextx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/mcp-tools/index.ts',
    'apps/server/src/services/runtimes/claude-code/mcp-tools/indexx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/mcp-tools/session-turn-facts.ts',
    'apps/server/src/services/runtimes/claude-code/mcp-tools/session-turn-factsx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/mcp-tools/tool-exposure.ts',
    'apps/server/src/services/runtimes/claude-code/mcp-tools/tool-exposurex.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/mcp-tools/helper-calls.ts',
    'apps/server/src/services/runtimes/claude-code/mcp-tools/helper-callsx.ts',
  ],
  [
    'apps/server/src/services/runtimes/shared/approval-verdict-block.ts',
    'apps/server/src/services/runtimes/shared/approval-verdict-blockx.ts',
  ],
  [
    'apps/server/src/services/runtimes/opencode/messaging/approvals.ts',
    'apps/server/src/services/runtimes/opencode/messaging/approvalsx.ts',
  ],
  [
    'apps/server/src/services/runtimes/doe/approvals.ts',
    'apps/server/src/services/runtimes/doe/approvalsx.ts',
  ],
  ...[
    'connectors/open-connector-turn',
    'codex/agent-context',
    'codex/codex-runtime',
    'opencode/messaging/turn-context',
    'opencode/opencode-runtime',
    'doe/context',
    'doe/tools',
  ].map((p) => [
    `apps/server/src/services/runtimes/${p}.ts`,
    `apps/server/src/services/runtimes/${p}x.ts`,
  ]),
  ['apps/server/src/services/spaces/x.ts', 'apps/server/src/services/spacesx/x.ts'],
  ['apps/server/src/services/identity/x.ts', 'apps/server/src/services/identityx/x.ts'],
  ['apps/server/src/services/computers/x.ts', 'apps/server/src/services/computersx/x.ts'],
  ['apps/server/src/services/rooms/limits/x.ts', 'apps/server/src/services/rooms/limitsx/x.ts'],
  ['apps/server/src/services/rooms/repo/x.ts', 'apps/server/src/services/rooms/repox/x.ts'],
  [
    'apps/server/src/services/rooms/turn-guards/x.ts',
    'apps/server/src/services/rooms/turn-guardsx/x.ts',
  ],
  [
    'apps/server/src/services/rooms/session-bindings/x.ts',
    'apps/server/src/services/rooms/session-bindingsx/x.ts',
  ],
  ['apps/server/src/services/session/origin/x.ts', 'apps/server/src/services/session/originx/x.ts'],
  [
    'apps/server/src/services/conversations/chat-messages/x.ts',
    'apps/server/src/services/conversationsx/x.ts',
  ],
  [
    'apps/server/src/services/session/turn-identity/x.ts',
    'apps/server/src/services/session/turn-identityx/x.ts',
  ],
  ['packages/shared/src/permissions/x.ts', 'packages/shared/src/permissionsx/x.ts'],
  ['packages/shared/src/permission-semantics.ts', 'packages/shared/src/permission-semanticsx.ts'],
  ['packages/shared/src/config-permissions.ts', 'packages/shared/src/config-permissionsx.ts'],
  ['packages/shared/src/agent-browser.ts', 'packages/shared/src/agent-browserx.ts'],
  ['packages/shared/src/agent-runtime.ts', 'packages/shared/src/agent-runtimex.ts'],
  ['packages/shared/src/untrusted-text.ts', 'packages/shared/src/untrusted-textx.ts'],
  ['packages/shared/src/approval-schemas.ts', 'packages/shared/src/approval-schemasx.ts'],
  ['packages/shared/src/ui-state-schema.ts', 'packages/shared/src/ui-state-schemax.ts'],
  [
    'packages/shared/src/extension-approval-schemas.ts',
    'packages/shared/src/extension-approval-schemasx.ts',
  ],
  ['packages/shared/src/cloud-origin.ts', 'packages/shared/src/cloud-originx.ts'],
  ['packages/shared/src/turn-rules.ts', 'packages/shared/src/turn-rulesx.ts'],
  ['packages/shared/src/session-folders.ts', 'packages/shared/src/session-foldersx.ts'],
  [
    'apps/server/src/services/runtimes/codex/tool-turn/launch-folder.ts',
    'apps/server/src/services/runtimes/codex/tool-turn/launch-folderx.ts',
  ],
  ['packages/shared/src/mark-source.ts', 'packages/shared/src/mark-sourcex.ts'],
  ['packages/shared/src/send-policy-schemas.ts', 'packages/shared/src/send-policy-schemasx.ts'],
  [
    'apps/server/src/startup/runtimes/turn-tool-list.ts',
    'apps/server/src/startup/runtimes/turn-tool-listx.ts',
  ],
  [
    'apps/server/src/startup/records/live-run-read.ts',
    'apps/server/src/startup/records/live-run-readx.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/identity/sdk-session-rebind.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/identity/sdk-session-rebindx.ts',
  ],
  ['apps/desktop/src/preload/index.ts', 'apps/desktopx/src/preload/index.ts'],
  ['apps/server/src/services/core/approvals/x.ts', 'apps/server/src/services/core/approvalsx/x.ts'],
  [
    'apps/server/src/services/core/mcp-tool-gate.ts',
    'apps/server/src/services/core/mcp-tool-gatex.ts',
  ],
  ['apps/server/src/lib/trusted-origins.ts', 'apps/server/src/lib/trusted-originsx.ts'],
  // Send to an agent (DOR-5155): the send resolver, a key's reach, and the turn's mark rule.
  ['apps/server/src/lib/sends/send-target.ts', 'apps/server/src/lib/sendsx/send-target.ts'],
  [
    'apps/server/src/lib/program-reach/chat-doors.ts',
    'apps/server/src/lib/program-reachx/chat-doors.ts',
  ],
  ['packages/shared/src/turn-origin.ts', 'packages/shared/src/turn-originx.ts'],
  ['packages/shared/src/turn-origin-marks.ts', 'packages/shared/src/turn-origin-marksx.ts'],
  ['packages/shared/src/turn-command-intent.ts', 'packages/shared/src/turn-command-intentx.ts'],
  [
    'apps/server/src/lib/secret-store/secret-file.ts',
    'apps/server/src/lib/secret-storex/secret-file.ts',
  ],
  [
    'apps/server/src/lib/http/agent-identity-header.ts',
    'apps/server/src/lib/http/agent-identity-headerx.ts',
  ],
  [
    'apps/server/src/services/core/streams/upgrade-router.ts',
    'apps/server/src/services/core/streamsx/upgrade-router.ts',
  ],
  ['apps/server/src/startup/upgrade-guards.ts', 'apps/server/src/startup/upgrade-guardsx.ts'],
  [
    'apps/server/src/services/communities/remote/pinned-origin.ts',
    'apps/server/src/services/communities/remotex/x.ts',
  ],
  ['apps/server/src/env.ts', 'apps/server/src/envx.ts'],
  ['apps/server/src/index.ts', 'apps/server/src/indexer.ts'],
  ['apps/server/src/computer-entry.ts', 'apps/server/src/computer-entryx.ts'],
  [
    'apps/server/src/__tests__/computer-entry-imports.test.ts',
    'apps/server/src/__tests__/computer-entry-importsx.test.ts',
  ],
  [
    'apps/server/src/__tests__/computer-entry-imports-baseline.json',
    'apps/server/src/__tests__/computer-entry-importsx-baseline.json',
  ],
  [
    'apps/server/src/__tests__/computer-entry.test.ts',
    'apps/server/src/__tests__/computer-entryx.test.ts',
  ],
  [
    'apps/server/src/__tests__/computer-entry-wire.test.ts',
    'apps/server/src/__tests__/computer-entry-wirex.test.ts',
  ],
  [
    'apps/server/src/__tests__/computer-entry-turns.test.ts',
    'apps/server/src/__tests__/computer-entry-turnsx.test.ts',
  ],
  [
    'apps/server/src/__tests__/computer-entry-crash.test.ts',
    'apps/server/src/__tests__/computer-entry-crashx.test.ts',
  ],
  [
    'apps/server/src/__tests__/fixtures/computer-entry-wire/crash.ts',
    'apps/server/src/__tests__/fixtures/computer-entry-wirex/crash.ts',
  ],
  [
    'apps/server/src/services/runtimes/claude-code/sessions/processes/chat-processes.ts',
    'apps/server/src/services/runtimes/claude-code/sessions/processesx/chat-processes.ts',
  ],
  [
    'apps/server/src/__tests__/computer-entry-graph.ts',
    'apps/server/src/__tests__/computer-entry-graphx.ts',
  ],
  [
    'apps/server/src/__tests__/fixtures/computer-entry-graph/with-auth-import.ts',
    'apps/server/src/__tests__/fixtures/computer-entry-graphx/with-auth-import.ts',
  ],
  ['apps/server/eslint-rules/sides.json', 'apps/server/eslint-rules/sidesx.json'],
  ['apps/server/eslint-rules/computer-wall.js', 'apps/server/eslint-rules/computer-wallx.js'],
  ['scripts/lib/code-only.mjs', 'scripts/lib/code-onlyx.mjs'],
  [
    'apps/server/src/services/core/sign-in-notices/sign-in-check-notifications.ts',
    'apps/server/src/services/core/sign-in-noticesx/sign-in-check-notifications.ts',
  ],
  ['apps/server/src/lib/process/network-fault.ts', 'apps/server/src/lib/processx/x.ts'],
  [
    'apps/server/src/services/extensions/settings/extension-settings.ts',
    'apps/server/src/services/extensionsx/x.ts',
  ],
  ...['relay', 'mesh', 'a2a-gateway', 'extension-api', 'connector-providers', 'cloud-api'].map(
    (p) => [`packages/${p}/x.ts`, `packages/${p}x/x.ts`]
  ),
  ['scripts/security-paths-check.mjs', 'scripts/other-security-paths-check.mjs'],
  [
    'apps/server/src/services/session/resolution/session-key-registry.ts',
    'apps/server/src/services/session/resolution/session-key-registryx.ts',
  ],
  [
    'apps/server/src/services/runtimes/codex/tool-turn/outside-text-reads.ts',
    'apps/server/src/services/runtimes/codex/tool-turn/outside-text-readsx.ts',
  ],
  [
    'apps/server/src/services/runtimes/codex/app-server/background-work.ts',
    'apps/server/src/services/runtimes/codex/app-server/background-workx.ts',
  ],
  [
    'apps/server/src/services/runtimes/codex/transport/app-server-turn-failures.ts',
    'apps/server/src/services/runtimes/codex/transport/app-server-turn-failuresx.ts',
  ],
  [
    'apps/server/src/startup/records/runless-marks.ts',
    'apps/server/src/startup/records/runless-marksx.ts',
  ],
  // The whole turn-port folder is listed too, so the miss sits beside the folder, not in it.
  [
    'apps/server/src/services/session/turn-port/live-runs.ts',
    'apps/server/src/services/session/turn-portx/live-runsx.ts',
  ],
  [
    'scripts/in-session-direct/check-in-session-direct.ts',
    'scripts/in-session-directx/check-in-session-direct.ts',
  ],
  [
    'scripts/__tests__/check-in-session-direct.test.ts',
    'scripts/__tests__/check-in-session-directx.test.ts',
  ],
  // The run record's one insert, the seat it writes and the type it is read as (C11-3).
  ['apps/server/src/services/runs/run-store.ts', 'apps/server/src/services/runsx/run-store.ts'],
  [
    'apps/server/src/services/runs/seat/run-seat.ts',
    'apps/server/src/services/runsx/seat/run-seat.ts',
  ],
  ['apps/server/src/services/runs/run-types.ts', 'apps/server/src/services/runsx/run-types.ts'],
  // The pause folders, pinned beside their parents (DOR-5158). The parents are
  // listed whole, so the miss sits beside the parent, not beside the folder.
  [
    'apps/server/src/services/session/turn-port/pause/pause-set.ts',
    'apps/server/src/services/session/turn-portx/pause/pause-set.ts',
  ],
  ['apps/server/src/services/runs/pause/x.ts', 'apps/server/src/services/runsx/pause/x.ts'],
  ['tools/security-approve/main.swift', 'tools/security-approver/x'],
];
for (const [match, miss] of pairs)
  test(`path boundary: ${match}`, () => {
    assert.equal(touchesSecurity([{ filename: match }], securityPathPattern()), true);
    assert.equal(touchesSecurity([{ filename: miss }], securityPathPattern()), false);
    assert.equal(
      touchesSecurity(
        [{ filename: 'docs/moved.md', previous_filename: match }],
        securityPathPattern()
      ),
      true
    );
  });
function fixture(files, labels = []) {
  const head = 'a'.repeat(40);
  const pr = {
    headRefOid: head,
    baseRefName: 'main',
    baseRefOid: 'c'.repeat(40),
    labels: labels.map((name) => ({ name })),
    changedFiles: files.length,
  };
  const outputs = [];
  const responses = [pr, [files], pr];
  return {
    outputs,
    responses,
    deps: { out: (s) => outputs.push(s), run: () => JSON.stringify(responses.shift()) },
  };
}
test('clear exits 0; matches refuse with or without label and print head/files', () => {
  const f = fixture([{ filename: 'docs/a.md' }]);
  assert.equal(checkPaths('3167', f.deps), 0);
  for (const labels of [[], ['security-reviewed']]) {
    const g = fixture([{ filename: 'apps/server/src/index.ts' }], labels);
    assert.equal(checkPaths('3167', g.deps), 1);
    assert.match(g.outputs.join('\n'), /a{40}/);
    assert.match(g.outputs.join('\n'), /index.ts/);
  }
});
test('renames, moved heads, incomplete listings and API errors fail closed', () => {
  const f = fixture([
    { filename: 'docs/a.md', previous_filename: 'tools/security-approve/main.swift' },
  ]);
  assert.equal(checkPaths('3167', f.deps), 1);
  const moved = fixture([]);
  moved.responses[2] = { headRefOid: 'b'.repeat(40) };
  assert.throws(() => checkPaths('3167', moved.deps), /moved/);
  const truncated = fixture([{ filename: 'docs/a.md' }]);
  truncated.responses[1] = [[]];
  assert.throws(() => checkPaths('3167', truncated.deps), /Incomplete/);
  assert.throws(
    () =>
      checkPaths('3167', {
        run: () => {
          throw new Error('API failed');
        },
      }),
    /API failed/
  );
  assert.throws(() => checkPaths('bad'), /Usage/);
});

test('same-head retarget refuses a stale nonsensitive file list', () => {
  for (const patch of [{ baseRefName: 'other' }, { baseRefOid: 'd'.repeat(40) }]) {
    const f = fixture([{ filename: 'docs/a.md' }]);
    f.responses[2] = { ...f.responses[2], ...patch };
    assert.throws(() => checkPaths('3167', f.deps), /base moved/);
  }
});
