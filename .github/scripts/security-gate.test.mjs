/* global console, Response, URL, structuredClone */
import './security-path-parity.test.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  groupMembers,
  touchesSecurity,
  githubApi,
  deepPatternOf,
  joinPathEntries,
  judgeFiles,
  queuedSensitiveDiff,
  securityDeepPathPattern,
  securityPathPattern,
  workflowFiles,
} from './security-gate.mjs';

// The list, one entry per line, from its home.
const pathList = readFileSync(
  new URL('./fixtures/security-path-pattern.regex', import.meta.url),
  'utf8'
);
const pattern = joinPathEntries(pathList);
const deepPattern = securityDeepPathPattern();
const groupEvent = {
  merge_group: { base_ref: 'refs/heads/main', base_sha: 'base', head_sha: 'group2' },
};
const entries = [
  {
    baseCommit: { oid: 'base' },
    headCommit: { oid: 'group1' },
    pullRequest: { number: 1, headRefOid: 'head1' },
  },
  {
    baseCommit: { oid: 'group1' },
    headCommit: { oid: 'group2' },
    pullRequest: { number: 2, headRefOid: 'head2' },
  },
];

test('the path list joins one entry per line, each line a pattern alone', () => {
  assert.equal(joinPathEntries(' a/ \n\n^b\\.ts$\n(^|/)c/ '), 'a/|^b\\.ts$|(^|/)c/');
  for (const [list, why] of [
    ['a/|b/', /two entries/],
    ['a/\na/', /repeats/],
    ['(a', /not a pattern/],
    ['', /missing/],
    [undefined, /missing/],
  ])
    assert.throws(() => joinPathEntries(list), why);
  // A bar inside a group, a class or escaped belongs to one entry.
  assert.equal(joinPathEntries('x/(a|b)/\n[|]\n\\|'), 'x/(a|b)/|[|]|\\|');
});

test('the gate reads its list one entry per line', () => {
  // The old single joined line is refused, never read.
  assert.equal(joinPathEntries(pathList), pattern);
  assert.throws(() => joinPathEntries(pattern), /two entries/);
  assert.equal(joinPathEntries('^a/\n^b/\n'), '^a/|^b/');
  assert.equal(joinPathEntries('^a/'), '^a/');
  assert.throws(() => joinPathEntries('^a/\n^a/'), /repeats/);
  assert.throws(() => joinPathEntries('^a/|^b/\n^c/'), /two entries/);
  for (const value of [undefined, '', '  \n '])
    assert.throws(() => joinPathEntries(value), /missing/);
  // A comment-looking line is refused, never matched as text.
  assert.throws(() => joinPathEntries('^a/\n# note\n^b/'), /comment/);
  // The gate reads the reviewed list.
  assert.equal(securityPathPattern(), pattern);
});

test('the deep-review list is one pattern on one line', () => {
  assert.equal(deepPatternOf('^(a|b)/\n'), '^(a|b)/');
  assert.equal(deepPatternOf('^a/'), '^a/');
  for (const text of ['', '\n', '^a/\n^b/\n', ' ^a/\n', '^a/\r\n'])
    assert.throws(() => deepPatternOf(text), /one pattern on one line/, JSON.stringify(text));
  assert.throws(() => deepPatternOf('^(a/\n'), SyntaxError);
  assert.equal(
    securityDeepPathPattern(),
    deepPatternOf(
      readFileSync(new URL('./fixtures/security-deep-path-pattern.regex', import.meta.url), 'utf8')
    )
  );
});

test('workflow path list covers Security’s complete list and both sides of renames', () => {
  for (const filename of [
    'apps/server/src/services/core/auth/a.ts',
    'apps/server/src/services/core/turn-power/a.ts',
    'apps/server/src/services/core/capabilities/a.ts',
    'apps/server/src/services/core/session-relay/a.ts',
    'apps/server/src/http/a.ts',
    'apps/server/src/routes/a.ts',
    'apps/server/src/middleware/mcp-auth.ts',
    'apps/server/src/middleware/host-guard.ts',
    // Who a caller is (DOR-5313): the principal, the program-credential headers
    // the session gate checks, and the audit actor's shape.
    'apps/server/src/lib/caller-principal.ts',
    'apps/server/src/lib/http/program-credential.ts',
    'packages/shared/src/audit-schemas.ts',
    // A program's wire shapes, with its one-time key (DOR-5313 PR2).
    'packages/shared/src/program-schemas.ts',
    // Published pages: the capabilities, the page reference and their wire shapes (publish-and-share PS5).
    'apps/server/src/services/publishing/a.ts',
    'packages/shared/src/dork-ref.ts',
    'packages/shared/src/publishing-schemas.ts',
    // The programs' composition root: whose programs, the audit and the owner reader (DOR-5313 PR2).
    'apps/server/src/startup/programs.ts',
    // The work queue's and the to-dos' owner checks ask memberMay (member checks G7, DOR-5337).
    'apps/server/src/services/work-queue/a.ts',
    'apps/server/src/services/todos/a.ts',
    // The computer-owner check and the one step that wires it (member checks G10, DOR-5150).
    'apps/server/src/services/core/computer-owner/a.ts',
    'apps/server/src/startup/steps/computer-owner.ts',
    // The files that make or pick a room viewer, or build the author it is for (member checks G8a, DOR-5150).
    ...[
      'rooms/service/a.ts',
      'rooms/messages/a.ts',
      'rooms/manage/room-directory.ts',
      'rooms/room-service.ts',
      'rooms/room-capabilities.ts',
      'rooms/visible-rooms-for-caller.ts',
      'rooms/ensure-team-room.ts',
      'communities/local/a.ts',
      'rooms/direct-chat/a.ts',
      'rooms/reseat/a.ts',
      'rooms/handoff/a.ts',
      'rooms/follow/room-follow-service.ts',
      'rooms/handles/rename-author-handle.ts',
      'rooms/attachments/protected-file-checks.ts',
      'rooms/index.ts',
      'core/links/link-lookups.ts',
      'canvas/doc-channel/http-composition.ts',
      'canvas/doc-channel/writes/authority-policy.ts',
      'session/browser-seat/ui-control.ts',
    ].map((p) => `apps/server/src/services/${p}`),
    'apps/server/src/startup/steps/rooms.ts',
    'apps/server/src/startup/steps/connector-services.ts',
    // The files that pick the owner's viewer through the one helper, or stop a turn for it
    // (member checks G8a PR 4, DOR-5150).
    'apps/server/src/services/rooms/manage/room-turn-control.ts',
    'apps/server/src/startup/steps/team-room-relay-adapters.ts',
    'apps/server/src/startup/steps/connector-events-approvals.ts',
    'apps/server/src/startup/relay-adapters.ts',
    'apps/server/src/services/core/protected-paths/protected-paths.ts',
    'apps/server/src/services/runtimes/claude-code/shell-guard/shell-check.ts',
    'apps/server/src/services/runtimes/claude-code/secret-files/secret-read-deny.ts',
    'apps/server/src/services/runtimes/codex/policy/protected-profile.ts',
    'apps/server/src/services/runtimes/shared/tools/shell-outside-text.ts',
    'packages/shared/src/git-hardening.ts',
    ...['connectors', 'relay', 'extensions', 'mesh', 'browser', 'session/local-browser'].map(
      (p) => `apps/server/src/services/${p}/a.ts`
    ),
    'apps/server/src/db/migrations/a.sql',
    'drizzle/a.sql',
    'packages/shared/src/schemas.ts',
    'packages/cli/src/lib/agent-browser/a.ts',
    '.github/workflows/pr-gates.yml',
    '.github/scripts/security-gate.mjs',
    'scripts/release-test.sh',
    'scripts/publish-test.sh',
    'tools/security-approve/Main.swift',
    'scripts/security-paths-check.mjs',
    '.claude/hooks/user-level-heavy-guard.sh',
    '.claude/hooks/heavy-command-guard.mjs',
    '.claude/hooks/lib/shell-command.mjs',
    '.claude/settings.json',
    'any/turn-ceiling.ts',
    'any/continuation-hold.ts',
    'any/agent-level.ts',
  ]) {
    assert.ok(touchesSecurity([{ filename }], pattern), filename);
    assert.ok(
      touchesSecurity([{ filename: 'docs/moved.md', previous_filename: filename }], pattern),
      `rename: ${filename}`
    );
  }
  assert.equal(touchesSecurity([{ filename: 'packages/shared/src/schemas.tsx' }], pattern), false);
  assert.equal(
    touchesSecurity([{ filename: 'apps/server/src/lib/caller-principals.ts' }], pattern),
    false
  );
});

test('workflow path list covers who a turn or a schedule runs as (DOR-3640)', () => {
  for (const filename of [
    'apps/server/src/services/tasks/approvals/schedule-owner.ts',
    'apps/server/src/services/tasks/lifecycle/create-task.ts',
    'apps/server/src/services/session/launch/launch-session.ts',
    'apps/server/src/services/session/launch/launch-caller.ts',
    'apps/server/src/services/core/agent-identity/agent-home.ts',
    'apps/server/src/services/tasks/agent-tools/task-agent-capabilities.ts',
    // `session_start`'s handler and capability, where C9b-9 and C11 moved them.
    'apps/server/src/services/core/operator/agent-tools/start-spin-off-capability.ts',
    'apps/server/src/services/tasks/agent-tools/task-tools.ts',
    // Already covered, and named here so a narrowing cannot drop them unseen.
    'apps/server/src/routes/session-launcher.ts',
    'apps/server/src/routes/tasks.ts',
    'apps/server/src/services/mesh/agent-path-lookup.ts',
    'apps/server/src/services/extensions/agent-tools/tool-binding.ts',
    'apps/server/src/services/core/capabilities/extension-contribution.ts',
  ]) {
    assert.ok(touchesSecurity([{ filename }], pattern), filename);
  }
  for (const filename of [
    'apps/server/src/services/session/history/history-window.ts',
    'apps/server/src/services/runtimes/claude-code/mcp-tools/mesh-tools.ts',
    'apps/client/src/layers/features/schedule-approval/ui/ScheduleApprovalCard.tsx',
    'docs/guides/tasks.mdx',
  ]) {
    assert.equal(touchesSecurity([{ filename }], pattern), false, filename);
  }
});

test('the P0 deep-review list names the identity paths, and only security paths', () => {
  const deep = [
    'apps/server/src/services/tasks/approvals/schedule-owner.ts',
    'apps/server/src/services/tasks/lifecycle/create-task.ts',
    'apps/server/src/services/session/launch/launch-session.ts',
    'apps/server/src/services/core/agent-identity/agent-home.ts',
    'apps/server/src/services/tasks/agent-tools/task-agent-capabilities.ts',
    'apps/server/src/services/core/operator/agent-tools/start-spin-off-capability.ts',
    // The cross-agent scheduling rule Claude Code is told, out of `mcp-tools/tasks/` (C11).
    'apps/server/src/services/runtimes/claude-code/messaging/turn-context/tasks-tools-context.ts',
    'apps/server/src/services/tasks/agent-tools/task-tools.ts',
    'apps/server/src/services/rooms/repo/room-repo-git.ts',
    // Who a turn may act as, and with what power (#dorkos, 2026-11-02 13:14).
    'apps/server/src/services/core/turn-power/agent-level-bound.ts',
    'apps/server/src/services/core/permissions/agent-level.ts',
    'apps/server/src/services/core/auth/accounts.ts',
    // Security's 07:13 Musts, folded in at 13:19: the git runners and where a session runs.
    'apps/server/src/lib/git-safety.ts',
    'packages/shared/src/safe-git.ts',
    // The marks a merged queue row carries on, from `core/turn-power/` (DOR-5158).
    'packages/shared/src/merged-holds.ts',
    'apps/server/src/services/core/runtime-registry.ts',
    'apps/server/src/services/workspace/room-session-place.ts',
  ];
  for (const filename of deep) {
    assert.ok(touchesSecurity([{ filename }], deepPattern), filename);
    // A deep path outside the main list would never reach the label check at all.
    assert.ok(touchesSecurity([{ filename }], pattern), `${filename} (main list)`);
  }
  for (const filename of [
    'apps/server/src/http/gate.ts',
    'apps/server/src/routes/tasks.ts',
    'apps/server/src/services/core/approvals/approval-service.ts',
    'apps/server/src/services/rooms/limits/turn-ceiling.ts',
    'apps/server/src/services/session/origin/origin.ts',
    'apps/server/src/services/runtimes/claude-code/mcp-tools/session-tools-extra.ts',
    'apps/server/src/services/runtimes/claude-code/mcp-tools/mesh-tools.ts',
    'apps/server/src/services/tasksx/a.ts',
    'apps/server/src/services/core/turn-powerx/a.ts',
    'apps/server/src/services/core/capabilities/registry.ts',
    'apps/server/src/services/core/authx/a.ts',
    'packages/shared/src/permissions/levels.ts',
    // On the main list only: a security path, but not a deep one.
    'apps/server/src/services/workspace/hooks.ts',
    'apps/server/src/services/record/audit/account-ids.ts',
    'apps/server/src/lib/git-safety.test-helpers.ts',
    'apps/server/src/services/core/runtime-registry-cache.ts',
    '.github/workflows/pr-gates.yml',
    'docs/guides/tasks.mdx',
  ]) {
    assert.equal(touchesSecurity([{ filename }], deepPattern), false, filename);
  }
});

test('the shell guard audit line and the OpenCode ask that carries a call folder are security paths (DOR-5469)', () => {
  for (const filename of [
    'apps/server/src/services/runtimes/claude-code/audit-tool-hooks.ts',
    'apps/server/src/services/runtimes/opencode/events/session-event-mapper.ts',
  ]) {
    assert.ok(touchesSecurity([{ filename }], pattern), filename);
  }
  for (const filename of [
    'apps/server/src/services/runtimes/claude-code/audit-tool-hooks-notes.ts',
    'apps/server/src/services/runtimes/claude-code/__tests__/audit-tool-hooks.test.ts',
    'apps/server/src/services/runtimes/opencode/events/session-event-mappers.ts',
    'apps/server/src/services/runtimes/opencode/events/event-mapper.ts',
  ]) {
    assert.equal(touchesSecurity([{ filename }], pattern), false, filename);
  }
});

test('installed package commands, and the person scope that lists them where it moved, are security paths (DOR-4440)', () => {
  for (const filename of [
    'apps/server/src/services/session/package-commands/package-command-turn.ts',
    'apps/server/src/services/session/package-commands/queue-package-command.ts',
    'apps/server/src/startup/steps/capability-wiring/command-chat-scope.ts',
    'apps/server/src/startup/steps/capability-wiring/runtime-menu-reader.ts',
  ]) {
    assert.ok(touchesSecurity([{ filename }], pattern), filename);
  }
  for (const filename of [
    'apps/server/src/services/session/package-commands-notes.ts',
    'apps/server/src/services/session/package-command.ts',
  ]) {
    assert.equal(touchesSecurity([{ filename }], pattern), false, filename);
  }
});

test('the wake registration store is a security path, by name (DOR-3563)', () => {
  // Security asked for the folder by name, not only through the wider runs/ entry.
  assert.ok(pathList.split('\n').includes('^apps/server/src/services/runs/wakes/'));
  for (const filename of [
    'apps/server/src/services/runs/wakes/wake-store.ts',
    'apps/server/src/services/runs/wakes/wake-facts.ts',
  ]) {
    assert.ok(touchesSecurity([{ filename }], pattern), filename);
  }
});

test('the per-build telemetry default and its build stamp are security paths (DOR-4999)', () => {
  for (const filename of [
    'packages/shared/src/telemetry-consent.ts',
    'packages/shared/src/telemetry-region.ts',
    'apps/server/src/lib/distribution/build-stamp.ts',
    'apps/server/src/lib/distribution/channel-default.ts',
    'apps/server/src/services/core/operator/config-write.ts',
    'apps/server/src/services/core/operator/config-write-policy.ts',
    'packages/cli/scripts/build-stamp.ts',
  ]) {
    assert.ok(touchesSecurity([{ filename }], pattern), filename);
  }
  for (const filename of [
    'packages/shared/src/telemetry-events.ts',
    'apps/server/src/lib/distribution-notes.md',
    'packages/cli/scripts/build.ts',
  ]) {
    assert.equal(touchesSecurity([{ filename }], pattern), false, filename);
  }
});

test("Security's 07:13 paths are security paths, and their look-alikes are not", () => {
  for (const filename of [
    'packages/db/drizzle/0000_magenta_gladiator.sql',
    'packages/db/src/schema/a2a.ts',
    'apps/server/src/lib/git-safety.ts',
    'packages/shared/src/safe-git.ts',
    'apps/server/src/services/session/message-dispatcher.ts',
    'apps/server/src/services/session/message-dispatcher/adopt.ts',
    'apps/server/src/services/core/runtime-registry.ts',
    'apps/server/src/services/workspace/hooks.ts',
    'apps/server/src/services/workspace/room-session-place.ts',
    'apps/server/src/services/relay/agent-tools/binding-tools.ts',
    'apps/server/src/services/record/audit/account-ids.ts',
    'apps/server/src/services/heartbeats/beat-chat.ts',
    'apps/server/src/services/session/fleet/auto-handoff.ts',
  ]) {
    assert.ok(touchesSecurity([{ filename }], pattern), filename);
  }
  for (const filename of [
    'packages/db/src/index.ts',
    'packages/db/drizzle.config.ts',
    'packages/shared/src/safe-git-helpers.ts',
    'apps/server/src/services/session/message-dispatcher-notes.md',
    'apps/server/src/services/core/runtime-registry-cache.ts',
    'apps/server/src/services/workspaces/a.ts',
    'apps/server/src/services/auditing/a.ts',
    // Its old home, which it left for `services/relay/` (a security path already, C9b).
    'apps/server/src/services/runtimes/claude-code/mcp-tools/binding-tools.ts',
    'apps/server/src/services/session/history/history-window.ts',
    'apps/server/src/services/work-queue-notes.ts',
    'apps/server/src/services/todos-archive/a.ts',
    'apps/server/src/services/core/computer-owner-notes.ts',
    // Look-alikes of the G8a room viewer entries (member checks G8a, DOR-5150).
    ...[
      'rooms/services/a.ts',
      'rooms/message/a.ts',
      // `rooms/manage/` is a security path whole since G8b PR 4, so its look-alike is a sibling folder.
      'rooms/manages/room-directory.ts',
      'rooms/room-services.ts',
      'rooms/room-capability.ts',
      'rooms/visible-rooms-for-callers.ts',
      'rooms/ensure-team-rooms.ts',
      'communities/locals/a.ts',
      'rooms/direct-chats/a.ts',
      'rooms/reseats/a.ts',
      'rooms/handoffs/a.ts',
      'rooms/follow/room-follow-services.ts',
      'rooms/handles/rename-author-handles.ts',
      'rooms/attachments/protected-file-check.ts',
      'rooms/index-notes.ts',
      'core/links/link-lookup.ts',
      'canvas/doc-channel/http-compositions.ts',
      'canvas/doc-channel/writes/authority-policies.ts',
      'session/browser-seat/ui-controls.ts',
    ].map((p) => `apps/server/src/services/${p}`),
    'apps/server/src/startup/steps/room.ts',
    'apps/server/src/startup/steps/connector-service.ts',
    // Look-alikes of the G8a PR 4 entries (member checks G8a, DOR-5150).
    'apps/server/src/services/rooms/manages/room-turn-control.ts',
    'apps/server/src/startup/steps/team-room-relay-adapter.ts',
    'apps/server/src/startup/steps/connector-events-approval.ts',
    'apps/server/src/startup/relay-adapter.ts',
  ]) {
    assert.equal(touchesSecurity([{ filename }], pattern), false, filename);
  }
});

test('workflow files: any workflow, by either name of a rename', () => {
  assert.deepEqual(
    workflowFiles([
      { filename: '.github/workflows/lint.yml' },
      { filename: '.github/workflows/x.YAML' },
      { filename: 'docs/moved.md', previous_filename: '.github/workflows/old.yml' },
      { filename: '.github/workflows/nested/a.yml' },
      { filename: '.github/workflows-x/a.yml' },
      { filename: 'docs/workflows/a.yml' },
    ]),
    ['.github/workflows/lint.yml', '.github/workflows/x.YAML', 'docs/moved.md']
  );
});

test('judge files: the security scripts and the two path lists, not look-alikes', () => {
  const judges = [
    '.github/scripts/fixtures/security-path-pattern.regex',
    '.github/scripts/fixtures/security-deep-path-pattern.regex',
    '.github/scripts/security-gate.mjs',
    '.github/scripts/security-label-at-head.mjs',
    '.github/Scripts/Security-Gate.mjs',
  ];
  for (const filename of judges) assert.deepEqual(judgeFiles([{ filename }]), [filename], filename);
  assert.deepEqual(judgeFiles([{ filename: 'docs/moved.md', previous_filename: judges[0] }]), [
    'docs/moved.md',
  ]);
  for (const filename of [
    '.github/scripts/required-workflow-runs.jq',
    '.github/scripts/fixtures/other.regex',
    '.github/scripts/fixtures/nested/security-x.regex',
    '.github/scripts/x/security-gate.mjs',
    'scripts/security-paths-check.mjs',
    'x/.github/scripts/security-gate.mjs',
    '.github/workflows/security-verdict.yml',
  ])
    assert.deepEqual(judgeFiles([{ filename }]), [], filename);
});

test('group resolution rejects empty, missing, cyclic and ambiguous membership', () => {
  assert.throws(() => groupMembers([], groupEvent.merge_group), /Cannot resolve/);
  assert.throws(() => groupMembers(entries, { base_sha: 'base', head_sha: 'base' }), /Empty/);
  assert.throws(
    () => groupMembers([...entries, entries[1]], groupEvent.merge_group),
    /Cannot resolve/
  );
  const cycle = structuredClone(entries);
  cycle[0].baseCommit.oid = 'group2';
  assert.throws(() => groupMembers(cycle, groupEvent.merge_group), /Cycle/);
});

test('GitHub client paginates the timeline and queue entries; API failures throw', async (t) => {
  const calls = [];
  const event = { event: 'labeled', created_at: '2026-11-08T11:00:00Z' };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/graphql')) {
      const { variables } = JSON.parse(options.body);
      return Response.json({
        data: {
          repository: {
            mergeQueue: {
              entries: {
                nodes: [entries[variables.after ? 1 : 0]],
                pageInfo: { hasNextPage: !variables.after, endCursor: 'next' },
              },
            },
          },
        },
      });
    }
    return Response.json(url.includes('page=2') ? [event] : [], {
      headers: url.includes('page=2') ? {} : { link: `<${url}&page=2>; rel="next"` },
    });
  });
  const api = githubApi('owner/repo', 'fake-test-token');
  assert.deepEqual(await api.timeline(1), [event]);
  assert.deepEqual(await api.queue('refs/heads/main'), entries);
  assert.equal(calls.length, 4);
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 403 }));
  await assert.rejects(api.timeline(1), /GitHub API 403/);
});

test('GitHub client reads the timeline and a branch-scoped activity feed', async (t) => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url);
    return Response.json([]);
  });
  const api = githubApi('owner/repo', 'fake');
  await api.timeline(7);
  await api.activity('fix/a&b');
  assert.match(urls[0], /\/issues\/7\/timeline\?per_page=100$/);
  assert.match(urls[1], /\/activity\?ref=fix%2Fa%26b&per_page=100$/);
});

test('GitHub client reads one page of check suites and refuses a longer list', async (t) => {
  let body = { total_count: 1, check_suites: [{ created_at: '2026-11-08T10:00:00Z' }] };
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  const api = githubApi('owner/repo', 'fake');
  assert.equal((await api.checkSuites('head1')).length, 1);
  body = { total_count: 101, check_suites: [] };
  await assert.rejects(api.checkSuites('head1'), /Incomplete check suite list/);
});

test('GitHub compare requests pin both SHA inputs and return page-one files', async (t) => {
  let called;
  t.mock.method(globalThis, 'fetch', async (url) => {
    called = url;
    return Response.json({
      base_commit: { sha: 'base' },
      merge_base_commit: { sha: 'base' },
      files: [{ filename: 'docs/a.md' }],
    });
  });
  const comparison = await githubApi('owner/repo', 'fake').compare('base', 'queuedHead');
  assert.match(called, /\/compare\/base\.\.\.queuedHead\?per_page=1&page=1$/);
  assert.equal(comparison.files[0].filename, 'docs/a.md');
});

test('GitHub commit pages pin the SHA and ask for one numbered page of 100', async (t) => {
  let called;
  t.mock.method(globalThis, 'fetch', async (url) => {
    called = url;
    return Response.json({
      sha: 'queuedHead',
      parents: [{ sha: 'base' }],
      files: [{ filename: 'docs/a.md' }],
    });
  });
  const commit = await githubApi('owner/repo', 'fake').commitPage('queuedHead', 3);
  assert.match(called, /\/repos\/owner\/repo\/commits\/queuedHead\?per_page=100&page=3$/);
  assert.equal(commit.files[0].filename, 'docs/a.md');
});

// queuedSensitiveDiff reads one queued entry's own diff between its pinned base
// and head: compare first, and at compare's 300-file cap the squash commit's own
// list, page by page.
const docFiles = (n) => Array.from({ length: n }, (_, i) => ({ filename: `docs/${i}.md` }));
const SENSITIVE = 'apps/desktop/src/preload/index.ts';
function queueApi(files, { compareFiles = files.slice(0, 300), commit, compare } = {}) {
  const pages = [];
  const comparisons = [];
  const api = {
    compare: async (base, sha) => {
      comparisons.push([base, sha]);
      return (
        compare?.(base, sha) ?? {
          base_commit: { sha: base },
          merge_base_commit: { sha: base },
          files: compareFiles,
        }
      );
    },
    commitPage: async (sha, page) => {
      pages.push([sha, page]);
      return {
        sha,
        parents: [{ sha: 'base' }],
        files: files.slice((page - 1) * 100, page * 100),
        ...commit?.(sha, page),
      };
    },
  };
  return { api, pages, comparisons };
}
const diff = (api, sha = 'group1') => queuedSensitiveDiff(api, 'base', sha, pattern);

test('a queued diff is read between its pinned base and head, never anything else', async () => {
  const q = queueApi([{ filename: 'docs/a.md' }]);
  assert.equal(await diff(q.api), false);
  assert.deepEqual(q.comparisons, [['base', 'group1']]);
  const s = queueApi([{ filename: SENSITIVE }]);
  assert.equal(await diff(s.api), true);
  for (const [base, sha, p] of [
    ['', 'group1', pattern],
    ['base', '', pattern],
    ['base', 'group1', ''],
  ])
    await assert.rejects(
      queuedSensitiveDiff(q.api, base, sha, p),
      /Missing immutable comparison input/
    );
});

test('queue comparison matches both sides of a rename', async () => {
  for (const files of [
    [{ filename: 'docs/moved.md', previous_filename: SENSITIVE }],
    [{ filename: SENSITIVE, previous_filename: 'docs/moved.md' }],
  ])
    assert.equal(await diff(queueApi(files).api), true);
});

test('queue comparison refuses API errors, missing lists, wrong base and duplicates', async () => {
  for (const comparison of [
    {},
    { base_commit: { sha: 'other' }, files: [] },
    {
      base_commit: { sha: 'base' },
      merge_base_commit: { sha: 'base' },
      files: [{ filename: 'docs/a' }, { filename: 'docs/a' }],
    },
  ])
    await assert.rejects(diff(queueApi([], { compare: () => comparison }).api), /Incomplete/);
  const { api } = queueApi([]);
  api.compare = async () => {
    throw new Error('Compare API failed');
  };
  await assert.rejects(diff(api), /Compare API failed/);
});

test('queued comparison rejects a divergent or absent merge base', async () => {
  for (const merge_base_commit of [undefined, { sha: 'divergent' }]) {
    const { api } = queueApi([], {
      compare: (base) => ({ base_commit: { sha: base }, merge_base_commit, files: [] }),
    });
    await assert.rejects(diff(api), /Incomplete queued-head comparison/);
  }
});

test('a queued commit under 300 files is judged from compare alone', async () => {
  const q = queueApi(docFiles(299), { compareFiles: docFiles(299) });
  assert.equal(await diff(q.api), false);
  assert.deepEqual(q.pages, []);
});

test('a queued commit at 300 or more files is read in full from its own commit', async () => {
  for (const [count, wantPages] of [
    [300, 4],
    [392, 4],
    [450, 5],
    // The last page short of GitHub's 3,000 cap ends the list without a 31st read.
    [2999, 30],
  ]) {
    const q = queueApi(docFiles(count));
    assert.equal(await diff(q.api), false);
    assert.deepEqual(
      q.pages.map(([, page]) => page),
      Array.from({ length: wantPages }, (_, i) => i + 1)
    );
  }
});

test('a security path past compare’s 300 files is caught', async () => {
  for (const entry of [
    { filename: SENSITIVE },
    // Both sides of a rename are matched there too.
    { filename: 'docs/moved.md', previous_filename: 'apps/desktop/src/main.ts' },
    // A removed file is a change too.
    { filename: 'apps/desktop/src/main.ts', status: 'removed' },
  ]) {
    const files = docFiles(392);
    files[350] = entry;
    assert.equal(await diff(queueApi(files).api), true, JSON.stringify(entry));
  }
});

test('a large queued commit logs counts only, never file names', async (t) => {
  const logged = [];
  t.mock.method(console, 'log', (line) => logged.push(String(line)));
  await diff(queueApi(docFiles(392)).api);
  assert.deepEqual(logged, ['Queued commit group1: 392 files over 4 pages']);
});

test('a large queued commit refuses a short, truncated or mismatched file list', async () => {
  const cases = [
    // Fewer files than compare already showed.
    { files: docFiles(250), compareFiles: docFiles(300) },
    // A compare file missing from the full list.
    {
      files: [...docFiles(299), { filename: 'docs/other.md' }, ...docFiles(400).slice(300)],
      compareFiles: docFiles(300),
    },
    // A compare rename the full list reports differently.
    {
      files: docFiles(392),
      compareFiles: [...docFiles(299), { filename: 'docs/299.md', previous_filename: 'docs/x.md' }],
    },
    // A page repeated: the list would hold duplicates.
    { files: docFiles(392), commit: (sha, page) => (page === 2 ? { files: docFiles(100) } : {}) },
    // A page that is not a list.
    { files: docFiles(392), commit: (sha, page) => (page === 2 ? { files: undefined } : {}) },
    // A file entry with no name, or a name that is not a string.
    { files: [...docFiles(391), { filename: '' }] },
    { files: [...docFiles(391), { filename: 42 }] },
    { files: [...docFiles(391), {}] },
    // A rename with no old name to check.
    { files: [...docFiles(391), { filename: 'docs/new.md', status: 'renamed' }] },
  ];
  for (const { files, compareFiles, commit } of cases) {
    const { api } = queueApi(files, { compareFiles: compareFiles ?? docFiles(300), commit });
    await assert.rejects(diff(api), /Incomplete/);
  }
});

test('each large-commit refusal names its reason', async () => {
  for (const [reason, files, opts] of [
    ['superset', docFiles(250), {}],
    ['page', docFiles(392), { commit: (sha, page) => (page === 2 ? { files: {} } : {}) }],
    ['parent', docFiles(392), { commit: () => ({ parents: [{ sha: 'other' }] }) }],
    ['sha', docFiles(392), { commit: () => ({ sha: 'otherHead' }) }],
    ['cap', docFiles(3000), {}],
    ['file', [...docFiles(391), { filename: 'docs/new.md', status: 'renamed' }], {}],
  ]) {
    const { api } = queueApi(files, { compareFiles: docFiles(300), ...opts });
    await assert.rejects(diff(api), new RegExp(`Incomplete queued-head file list \\(${reason}\\)`));
  }
});

test('a large queued commit refuses a head that is not one squash commit on its base', async () => {
  for (const commit of [
    () => ({ parents: [{ sha: 'other' }] }),
    () => ({ parents: [{ sha: 'base' }, { sha: 'head1' }] }),
    () => ({ parents: [] }),
    () => ({ parents: undefined }),
    () => ({ sha: 'otherHead' }),
    // A page past the first that names a different parent.
    (sha, page) => (page === 3 ? { parents: [{ sha: 'other' }] } : {}),
  ]) {
    const { api } = queueApi(docFiles(392), { commit });
    await assert.rejects(diff(api), /Incomplete queued-head file list/);
  }
});

test('a large queued commit refuses at 3,000 files, GitHub’s cap on a commit’s list', async () => {
  const q = queueApi(docFiles(3000));
  await assert.rejects(diff(q.api), /Incomplete queued-head file list/);
  assert.ok(q.pages.every(([, page]) => page <= 30));
});

test('a large queued commit refuses when the commit API errors', async () => {
  const { api } = queueApi(docFiles(392));
  const listed = api.commitPage;
  api.commitPage = async (sha, page) => {
    if (page === 2) throw new Error('GitHub API 502 at /repos/owner/repo/commits/group1');
    return listed(sha, page);
  };
  await assert.rejects(diff(api), /GitHub API 502/);
});

test('a large queued commit still refuses a compare with the wrong base', async () => {
  const q = queueApi(docFiles(392), {
    compare: () => ({
      base_commit: { sha: 'other' },
      merge_base_commit: { sha: 'other' },
      files: docFiles(300),
    }),
  });
  await assert.rejects(diff(q.api), /Incomplete queued-head comparison/);
  assert.deepEqual(q.pages, []);
});
