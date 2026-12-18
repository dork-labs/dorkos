import './security-path-parity.test.mjs';
/* global console, URL, structuredClone, Response, process, queueMicrotask */
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  checkPullRequest as runPullRequest,
  checkMergeGroup as runMergeGroup,
  groupMembers,
  touchesSecurity,
  latestReview,
  githubApi,
  deepPatternOf,
  joinPathEntries,
  pathPatternFromWorkflow,
  prGatesSignoff,
  NOT_REQUIRED,
  securityDeepPathPattern,
  securityPathPattern,
} from './security-gate.mjs';
import { REQUIRED_RULESET_NAME } from './security-required-checks.mjs';

const workflow = readFileSync(new URL('../workflows/security-gate.yml', import.meta.url), 'utf8');
const initializerWorkflow = readFileSync(
  new URL('../workflows/security-review-initialize.yml', import.meta.url),
  'utf8'
);
// The list, one entry per line, from its home.
const pathList = readFileSync(
  new URL('./fixtures/security-path-pattern.regex', import.meta.url),
  'utf8'
);
const pattern = joinPathEntries(pathList);
const deepPattern = /^ {2}SECURITY_DEEP_PATH_PATTERN: '(.*)'$/m.exec(workflow)[1];
const appSlug = 'dorkos-security-review';
const botUserId = 424242;
const checkPullRequest = (api, event, pattern, options = {}) =>
  runPullRequest(api, event, pattern, { botUserId, deepPattern, ...options });
const checkMergeGroup = (api, event, pattern, options) =>
  runMergeGroup(api, event, pattern, botUserId, deepPattern, options);
const approved = {
  context: 'security-review',
  state: 'success',
  creator: { login: `${appSlug}[bot]`, id: botUserId },
  id: 123,
};
const prEvent = {
  pull_request: {
    number: 1,
    head: { sha: 'head1' },
    updated_at: '2026-11-08T11:00:00Z',
  },
};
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
function fixture({
  files = ['apps/server/src/http/gate.ts'],
  statuses = {},
  labels = ['security-reviewed'],
  timeline = [],
  activity = [],
  checkRuns = {},
} = {}) {
  const comments = [];
  const writes = [];
  const requiredReads = [];
  const heads = { 1: 'head1', 2: 'head2' };
  const api = {
    pr: async (number) => ({
      head: { sha: heads[number], ref: 'fix/checks' },
      base: { ref: 'main', sha: 'base' },
      changed_files: files.length,
      labels: labels.map((name) => ({ name })),
    }),
    timeline: async () => timeline,
    activity: async () => activity,
    files: async () => files.map((filename) => ({ filename })),
    compare: async (base) => ({
      base_commit: { sha: base },
      merge_base_commit: { sha: base },
      files: files.map((filename) => ({ filename })),
    }),
    statuses: async (sha) => statuses[sha] ?? [],
    rulesets: async () => {
      requiredReads.push('rulesets');
      return [{ id: 7, name: REQUIRED_RULESET_NAME }];
    },
    ruleset: async (id) => {
      requiredReads.push(`ruleset:${id}`);
      return {
        rules: [
          {
            type: 'required_status_checks',
            parameters: { required_status_checks: [{ context: 'test' }] },
          },
        ],
      };
    },
    checkRuns: async (sha) => {
      requiredReads.push(`checkRuns:${sha}`);
      return checkRuns[sha] ?? [];
    },
    setStatus: async (sha, state, description) => {
      writes.push({ sha, state });
      const review = {
        context: 'security-review',
        state,
        description,
        creator: { login: 'github-actions[bot]' },
        id: 124,
      };
      statuses[sha] = [review];
      return review;
    },
    comments: async (number) => comments.filter((c) => c.number === number),
    comment: async (number, body) => {
      comments.push({ number, body, user: { login: 'github-actions[bot]' } });
    },
    queue: async () => structuredClone(entries),
  };
  return { api, comments, writes, heads, statuses, requiredReads };
}

const PUSHED = '2026-11-08T09:00:00Z';
const CHECKED = '2026-11-08T10:00:00Z';
const LABELLED = '2026-11-08T11:00:00Z';
const labelled = (name, at) => ({
  event: 'labeled',
  label: { name },
  created_at: at,
  actor: { type: 'User' },
});
const requiredRun = (sha, at = CHECKED) => ({
  name: 'test',
  head_sha: sha,
  status: 'completed',
  conclusion: 'success',
  completed_at: at,
});
function labelFixture({ deep = false, reviewAt = LABELLED, deepAt = LABELLED } = {}) {
  const labels = ['security-reviewed', ...(deep ? ['security-deep-reviewed'] : [])];
  const timeline = [
    labelled('security-reviewed', reviewAt),
    ...(deep ? [labelled('security-deep-reviewed', deepAt)] : []),
  ];
  return fixture({
    files: [
      deep ? 'apps/server/src/services/tasks/create-task.ts' : 'apps/server/src/http/gate.ts',
    ],
    labels,
    timeline,
    activity: [
      { after: 'head1', ref: 'refs/heads/fix/checks', timestamp: PUSHED },
      { after: 'head2', ref: 'refs/heads/fix/checks', timestamp: PUSHED },
    ],
    statuses: {
      head1: [{ ...approved, created_at: '2026-11-08T12:00:00Z' }],
      head2: [{ ...approved, created_at: '2026-11-08T12:00:00Z' }],
    },
    checkRuns: {
      head1: [requiredRun('head1')],
      head2: [requiredRun('head2')],
    },
  });
}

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

test('the gate reads its list one entry per line, in the env and in the workflow', () => {
  // The env carries the lines; the old single joined line is refused, never read.
  assert.equal(joinPathEntries(pathList), pattern);
  assert.throws(() => joinPathEntries(pattern), /two entries/);
  assert.equal(joinPathEntries('^a/\n^b/\n'), '^a/|^b/');
  assert.equal(joinPathEntries('^a/'), '^a/');
  assert.throws(() => joinPathEntries('^a/\n^a/'), /repeats/);
  assert.throws(() => joinPathEntries('^a/|^b/\n^c/'), /two entries/);
  for (const value of [undefined, '', '  \n '])
    assert.throws(() => joinPathEntries(value), /missing/);
  // The workflow: a literal block of lines; the old quoted line is no list at all.
  const block = "env:\n  SECURITY_PATH_PATTERN: |-\n    ^a/\n    ^b/\n  OTHER: 'x'\n";
  assert.equal(pathPatternFromWorkflow(block), '^a/|^b/');
  const quoted = "env:\n  SECURITY_PATH_PATTERN: '^a/|^b/'\n  OTHER: 'x'\n";
  assert.throws(() => pathPatternFromWorkflow(quoted), /missing/);
  assert.throws(() => pathPatternFromWorkflow('env:\n  OTHER: x\n'), /missing/);
  // A blank line inside the block is refused, so no file reader sees a shorter
  // list than the env; blank lines after it, before the next key, end it.
  const gap = 'env:\n  SECURITY_PATH_PATTERN: |-\n    ^a/\n\n    ^b/\n  OTHER: x\n';
  assert.throws(() => pathPatternFromWorkflow(gap), /blank line/);
  const after = 'env:\n  SECURITY_PATH_PATTERN: |-\n    ^a/\n    ^b/\n\n  # next\n  OTHER: x\n';
  assert.equal(pathPatternFromWorkflow(after), '^a/|^b/');
  // A comment-looking line is content to YAML: refused, never matched as text.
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
  assert.equal(securityDeepPathPattern(), deepPattern);
});

test('label-at-head finds the required ruleset by exact name', async () => {
  const f = labelFixture();
  f.api.rulesets = async () => [
    { id: 6, name: `${REQUIRED_RULESET_NAME} old` },
    { id: 7, name: REQUIRED_RULESET_NAME },
  ];
  assert.equal(
    await runPullRequest(f.api, prEvent, pattern, { botUserId: '0', deepPattern }),
    'Security status verified'
  );
  assert.ok(f.requiredReads.includes('ruleset:7'));
});

test('label-at-head refuses a missing, duplicate or unreadable required ruleset', async () => {
  for (const rulesets of [
    [],
    [
      { id: 7, name: REQUIRED_RULESET_NAME },
      { id: 8, name: REQUIRED_RULESET_NAME },
    ],
  ]) {
    const f = labelFixture();
    f.api.rulesets = async () => rulesets;
    await assert.rejects(
      runPullRequest(f.api, prEvent, pattern, { botUserId: '0', deepPattern }),
      /ruleset named main: merge queue/
    );
  }
  const failed = labelFixture();
  failed.api.rulesets = async () => {
    throw new Error('Ruleset API failed');
  };
  await assert.rejects(
    runPullRequest(failed.api, prEvent, pattern, { botUserId: '0', deepPattern }),
    /Ruleset API failed/
  );
});

for (const [pathName, run] of [
  ['PR', (api) => runPullRequest(api, prEvent, pattern, { botUserId: '0', deepPattern })],
]) {
  test(`${pathName} path refuses security-reviewed before the last required check`, async () => {
    const f = labelFixture({ reviewAt: '2026-11-08T09:30:00Z' });
    await assert.rejects(
      run(f.api),
      /security-reviewed went on before the last required check \(test\) finished; remove it and add it again/
    );
  });

  test(`${pathName} path refuses security-deep-reviewed before the last required check`, async () => {
    const f = labelFixture({ deep: true, deepAt: '2026-11-08T09:30:00Z' });
    await assert.rejects(
      run(f.api),
      /security-deep-reviewed went on before the last required check \(test\) finished; remove it and add it again/
    );
  });
}

// The merge queue with no App set asks what pr-gates asked at entry (DOR-5119):
// Security's signed review or the cloud verdict, per queued PR, at its pinned head.
// Labels, their age and the required checks' age no longer decide there.
function signoffSpy(answer = () => ({ passed: true, reason: 'SIGNOFF pass: test' })) {
  const calls = [];
  const signoff = async (number, sha) => {
    calls.push([number, sha]);
    return answer(number, sha);
  };
  return { calls, signoff };
}
const queueNoApp = (api, signoff) =>
  runMergeGroup(api, groupEvent, pattern, '0', deepPattern, { signoff });

test('queue, no App: the sign-off at each pinned head decides, not the labels', async () => {
  const f = labelFixture({ reviewAt: '2026-11-08T09:30:00Z' });
  const spy = signoffSpy();
  assert.match(await queueNoApp(f.api, spy.signoff), /PR #2: Security sign-off verified/);
  assert.deepEqual(spy.calls, [
    [1, 'head1'],
    [2, 'head2'],
  ]);
  assert.deepEqual(f.requiredReads, []);
});

test('queue, no App: a P0 path with no deep label passes on the sign-off', async () => {
  const f = fixture({ files: ['apps/server/src/services/tasks/create-task.ts'], labels: [] });
  assert.match(await queueNoApp(f.api, signoffSpy().signoff), /Security sign-off verified/);
});

test('queue, no App: one batched PR without a sign-off refuses the group', async () => {
  const f = fixture({ labels: ['security-reviewed', 'security-deep-reviewed'] });
  const spy = signoffSpy((number) =>
    number === 2
      ? { passed: false, reason: '#2 at head2 has no signed review and no passing cloud verdict' }
      : { passed: true, reason: 'SIGNOFF pass: test' }
  );
  await assert.rejects(
    queueNoApp(f.api, spy.signoff),
    /PR #2: no Security sign-off at head2 \(#2 at head2 has no signed review/
  );
  assert.deepEqual(spy.calls, [
    [1, 'head1'],
    [2, 'head2'],
  ]);
});

test('queue, no App: hold refuses before any sign-off is read', async () => {
  const f = fixture({ labels: ['security-reviewed', 'hold'] });
  const spy = signoffSpy();
  await assert.rejects(
    queueNoApp(f.api, spy.signoff),
    /PR #1: no Security sign-off at head1 \(the hold label is on\)/
  );
  assert.deepEqual(spy.calls, []);
});

test('queue, no App: a sign-off that cannot decide fails the group closed', async () => {
  const f = fixture();
  const spy = signoffSpy(() => {
    throw new Error('PR #1: could not decide');
  });
  await assert.rejects(queueNoApp(f.api, spy.signoff), /could not decide/);
});

test('queue, no App: a head that moves after the sign-off still refuses', async () => {
  const f = fixture();
  const spy = signoffSpy((number) => {
    if (number === 1) f.heads[1] = 'head9';
    return { passed: true, reason: 'SIGNOFF pass: test' };
  });
  await assert.rejects(queueNoApp(f.api, spy.signoff), /PR #1 head moved/);
});

test('queue, no App: a docs-only group needs no sign-off', async () => {
  const f = fixture({ files: ['docs/a.mdx'], labels: [] });
  const spy = signoffSpy();
  assert.match(await queueNoApp(f.api, spy.signoff), /no security paths \(computed\)/);
  assert.deepEqual(spy.calls, []);
});

test('queue, App mode: the sign-off is never consulted', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  const spy = signoffSpy(() => ({ passed: false, reason: 'must not be read' }));
  assert.match(
    await runMergeGroup(f.api, groupEvent, pattern, botUserId, deepPattern, {
      signoff: spy.signoff,
    }),
    /Security status verified/
  );
  assert.deepEqual(spy.calls, []);
});

const SHA40 = 'a'.repeat(40);
function fakeRun(code, stdout, stderr = '') {
  const calls = [];
  const run = (file, args, options, done) => {
    calls.push({ file, args });
    const error = code === 0 ? null : Object.assign(new Error('exit'), { code });
    queueMicrotask(() => done(error, stdout, stderr));
  };
  return { calls, run };
}

test('prGatesSignoff runs pr-gates-check.sh signoff for exactly that PR and head', async () => {
  const fake = fakeRun(0, 'chatter\nSIGNOFF pass: the cloud Security lens passed #12\n');
  assert.deepEqual(await prGatesSignoff(12, SHA40, fake.run), {
    passed: true,
    reason: 'SIGNOFF pass: the cloud Security lens passed #12',
  });
  assert.equal(fake.calls[0].file, 'bash');
  assert.match(fake.calls[0].args[0], /scripts\/pr-gates-check\.sh$/);
  assert.deepEqual(fake.calls[0].args.slice(1), ['signoff', '12', SHA40]);
});

test('prGatesSignoff reads exit 1 with a verdict line as a refusal with its reason', async () => {
  const fake = fakeRun(1, '', "SIGNOFF none: #12's head is now bbbbbbbbbb, not aaaaaaaaaa\n");
  assert.deepEqual(await prGatesSignoff(12, SHA40, fake.run), {
    passed: false,
    reason: "#12's head is now bbbbbbbbbb, not aaaaaaaaaa",
  });
});

test('prGatesSignoff fails closed on anything it cannot read as a verdict', async () => {
  for (const [code, out] of [
    [2, ''],
    [0, 'no verdict line\n'],
    [0, 'SIGNOFF none: contradicts exit 0\n'],
    [1, 'SIGNOFF pass: contradicts exit 1\n'],
    [1, ''],
    [127, ''],
  ])
    await assert.rejects(prGatesSignoff(12, SHA40, fakeRun(code, out).run), /could not decide/);
});

test('prGatesSignoff refuses a malformed PR number or head before running anything', () => {
  const fake = fakeRun(0, 'SIGNOFF pass: x\n');
  for (const [number, sha] of [
    [0, SHA40],
    [-1, SHA40],
    [1.5, SHA40],
    ['12', SHA40],
    [12, 'a'.repeat(39)],
    [12, 'A'.repeat(40)],
    [12, `${SHA40}\n`],
    [12, '--help'],
  ])
    assert.throws(() => prGatesSignoff(number, sha, fake.run), /Bad (PR number|head)/);
  assert.equal(fake.calls.length, 0);
});

test('prGatesSignoff verifies a real signed marker end to end through pr-gates-check.sh', async () => {
  // The workflow runs the real script; this drives it with a stubbed gh and a throwaway key.
  const dir = mkdtempSync(join(tmpdir(), 'qgate-'));
  try {
    const key = join(dir, 'key');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 't', '-f', key]);
    writeFileSync(
      join(dir, 'allowed_signers'),
      `security@dorkos namespaces="dorkos-security-review" ${readFileSync(`${key}.pub`, 'utf8')}`
    );
    const text = `dorkos-security-review v1 repo=made-up/repo pr=12 head=${SHA40} verdict=pass`;
    const sig = execFileSync(
      'ssh-keygen',
      ['-q', '-Y', 'sign', '-f', key, '-n', 'dorkos-security-review'],
      {
        input: text,
      }
    ).toString();
    const body = `<!-- ${text}\n${sig.trim()}\n-->`;
    const answers = {
      pull: {
        head: { sha: SHA40, repo: { full_name: 'made-up/repo' } },
        base: { repo: { full_name: 'made-up/repo' } },
        user: { login: 'made-up-dev' },
        changed_files: 1,
      },
      statuses: [],
      files: [{ filename: 'apps/server/src/http/gate.ts' }],
      comments: [{ id: 101, created_at: '2026-11-29T00:00:00Z', body }],
    };
    for (const [name, value] of Object.entries(answers))
      writeFileSync(join(dir, `${name}.json`), JSON.stringify(value));
    // A gh stub: the endpoint picks the answer; --jq filters are applied by jq as gh would.
    writeFileSync(
      join(dir, 'gh'),
      `#!/usr/bin/env bash
url=; filter=.
while [ $# -gt 0 ]; do case "$1" in --jq) filter=$2; shift 2;; --paginate|api) shift;; *) [ -z "$url" ] && url=$1; shift;; esac; done
case "$url" in
  */pulls/*/files*) f=files ;; */pulls/*) f=pull ;; */statuses*) f=statuses ;; */comments*) f=comments ;; *) exit 1 ;;
esac
jq -rc "$filter" "${dir}/$f.json"
`,
      { mode: 0o755 }
    );
    const env = {
      ...process.env,
      GH: join(dir, 'gh'),
      REPO: 'made-up/repo',
      ALLOWED_SIGNERS: join(dir, 'allowed_signers'),
    };
    const run = (file, args, options, done) =>
      import('node:child_process').then(({ execFile }) =>
        execFile(file, args, { ...options, env }, done)
      );
    assert.deepEqual(await prGatesSignoff(12, SHA40, run), {
      passed: true,
      reason: `SIGNOFF pass: Security's signed review for #12 at ${SHA40.slice(0, 10)}`,
    });
    writeFileSync(join(dir, 'comments.json'), '[]');
    const refused = await prGatesSignoff(12, SHA40, run);
    assert.equal(refused.passed, false);
    assert.match(refused.reason, /no signed review and no passing cloud verdict/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a PR still waiting for its label does not read required checks', async () => {
  const f = fixture({
    labels: [],
    activity: [{ after: 'head1', ref: 'refs/heads/fix/checks', timestamp: PUSHED }],
  });
  assert.match(
    await runPullRequest(f.api, prEvent, pattern, { botUserId: '0', deepPattern }),
    /^security-review \(not required; pr-gates decides\):/
  );
  assert.deepEqual(f.requiredReads, []);
});

test('labelled, same approved head: passes without overwriting Security', async () => {
  const { api, writes, comments } = fixture({ statuses: { head1: [approved] } });
  await checkPullRequest(api, prEvent, pattern);
  assert.deepEqual(writes, []);
  assert.deepEqual(comments, []);
});

test('labelled, new push: pending, then fails in the queue despite old success', async () => {
  const f = fixture({ statuses: { oldHead: [approved] } });
  await checkPullRequest(f.api, prEvent, pattern, { write: true, requireApproval: false });
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /pending on head1/);
  assert.deepEqual(f.writes, [{ sha: 'head1', state: 'pending' }]);
  await assert.rejects(
    checkMergeGroup(f.api, groupEvent, pattern),
    /no security-review success on head1/
  );
});

test('unlabelled, no security paths: automatically approved', async () => {
  const f = fixture({ files: ['apps/client/src/example.ts'] });
  const pr = f.api.pr;
  f.api.pr = async (n) => ({ ...(await pr(n)), labels: [] });
  await checkPullRequest(f.api, prEvent, pattern, { write: true, requireApproval: false });
  await checkPullRequest(f.api, prEvent, pattern);
  assert.equal(f.statuses.head1[0].description, 'no security paths');
  assert.deepEqual(f.comments, []);
});

test('Security approval followed by a rerun clears the PR gate', async () => {
  const f = fixture();
  await checkPullRequest(f.api, prEvent, pattern, { write: true, requireApproval: false });
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /pending/);
  f.statuses.head1 = [approved];
  await checkPullRequest(f.api, prEvent, pattern);
  assert.equal(f.writes.length, 1);
});

test('merge_group with a moved head fails even if the old head was approved', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  f.heads[1] = 'newHead';
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /head moved/);
});

test('merge_group with two PRs: one missing status fails', async () => {
  const f = fixture({ statuses: { head1: [approved] } });
  await assert.rejects(
    checkMergeGroup(f.api, groupEvent, pattern),
    /PR #2: no security-review success/
  );
  assert.deepEqual(
    f.comments.map((c) => c.number),
    []
  );
});

test('merge_group with all exact heads approved passes', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  await checkMergeGroup(f.api, groupEvent, pattern);
  assert.deepEqual(f.writes, []);
});

// Under a HEADGREEN merge queue an earlier entry merges on the LAST entry's
// build, so its own security-gate run may never be awaited. The last entry's
// run has to catch it: groupMembers walks from that head back to the base.
test('merge_group judged on its last entry still fails closed on an earlier unapproved entry', async () => {
  const f = fixture({ statuses: { head2: [approved], head3: [approved] } });
  f.heads[3] = 'head3';
  const three = [
    ...entries,
    {
      baseCommit: { oid: 'group2' },
      headCommit: { oid: 'group3' },
      pullRequest: { number: 3, headRefOid: 'head3' },
    },
  ];
  f.api.queue = async () => structuredClone(three);
  const lastEntry = { merge_group: { ...groupEvent.merge_group, head_sha: 'group3' } };
  await assert.rejects(
    checkMergeGroup(f.api, lastEntry, pattern),
    /PR #1: no security-review success on head1/
  );
  f.statuses.head1 = [approved];
  await checkMergeGroup(f.api, lastEntry, pattern);
});

test('a push while reading a status fails', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  f.api.statuses = async () => {
    f.heads[1] = 'moved';
    return [approved];
  };
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /head moved/);
});

test('rebuilt/dequeued group fails even if the replacement head is approved', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  let reads = 0;
  f.api.queue = async () => (++reads === 1 ? entries : []);
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /Cannot resolve queued commit/);
});

// DOR-3564: a group stacked on another entry's group starts before GitHub fills
// in its own entry's headCommit. The first walk finds nothing; a re-read finds it.
function fakePoll() {
  let clock = 0;
  const poll = {
    intervalMs: 5000,
    timeoutMs: 60_000,
    sleeps: 0,
    sleep: async (ms) => {
      poll.sleeps += 1;
      clock += ms;
    },
    now: () => clock,
  };
  return poll;
}

test('merge_group re-reads the queue while its own commit is not in it yet', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  const unfilled = structuredClone(entries);
  delete unfilled[1].headCommit;
  let reads = 0;
  f.api.queue = async () => structuredClone(++reads <= 2 ? unfilled : entries);
  const poll = fakePoll();
  await checkMergeGroup(f.api, groupEvent, pattern, { poll });
  assert.equal(poll.sleeps, 2);
});

test('merge_group still fails closed when its commit never reaches the queue', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  let reads = 0;
  f.api.queue = async () => {
    reads += 1;
    return [];
  };
  const poll = fakePoll();
  await assert.rejects(
    checkMergeGroup(f.api, groupEvent, pattern, { poll }),
    /Cannot resolve queued commit group2/
  );
  assert.equal(reads, 13); // at 0s, then every 5s up to the 60s deadline
});

test('merge_group never re-reads a queue it can read but not trust', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  const incomplete = structuredClone(entries);
  delete incomplete[1].pullRequest.headRefOid;
  f.api.queue = async () => structuredClone(incomplete);
  const poll = fakePoll();
  await assert.rejects(
    checkMergeGroup(f.api, groupEvent, pattern, { poll }),
    /Incomplete queue entry/
  );
  assert.equal(poll.sleeps, 0);
});

test('incomplete file listing and stale PR events fail closed', async () => {
  const f = fixture();
  f.api.files = async () => [];
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /Incomplete PR file list/);
  f.heads[1] = 'newHead';
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /head moved/);
});

test('latest refusal defeats an older success; other contexts grant nothing', () => {
  const refused = { context: 'security-review', state: 'failure' };
  assert.equal(latestReview([refused, approved]), refused);
  assert.equal(latestReview([{ context: 'test', state: 'success' }]), undefined);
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
    '.github/workflows/security-gate.yml',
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
    '.github/workflows/security-gate.yml',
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

test('GitHub client paginates statuses, files and queue entries; API failures throw', async (t) => {
  const calls = [];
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
    return Response.json(url.includes('page=2') ? [approved] : [], {
      headers: url.includes('page=2') ? {} : { link: `<${url}&page=2>; rel="next"` },
    });
  });
  const api = githubApi('owner/repo', 'fake-test-token');
  assert.deepEqual(await api.statuses('head1'), [approved]);
  assert.deepEqual(await api.files(1), [approved]);
  assert.deepEqual(await api.queue('refs/heads/main'), entries);
  assert.equal(calls.length, 6);
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 403 }));
  await assert.rejects(api.statuses('head1'), /GitHub API 403/);
});

test('GitHub client reads named rulesets and paginates check runs', async (t) => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url);
    if (url.includes('/check-runs')) return Response.json({ check_runs: [requiredRun('head1')] });
    if (/\/rulesets\/7$/.test(url)) return Response.json({ id: 7, rules: [] });
    return Response.json([{ id: 7, name: REQUIRED_RULESET_NAME }]);
  });
  const api = githubApi('owner/repo', 'fake-test-token');
  assert.equal((await api.rulesets())[0].name, REQUIRED_RULESET_NAME);
  assert.equal((await api.ruleset(7)).id, 7);
  assert.equal((await api.checkRuns('head1'))[0].name, 'test');
  assert.match(urls[0], /\/rulesets\?per_page=100$/);
  assert.match(urls[1], /\/rulesets\/7$/);
  assert.match(urls[2], /\/commits\/head1\/check-runs\?filter=all&per_page=100$/);
});

test('same SHA with a different base cannot reuse a no-security-paths approval', async () => {
  const automatic = { ...approved, description: 'no security paths' };
  const f = fixture({ statuses: { head1: [automatic], head2: [approved] } });
  await checkPullRequest(f.api, prEvent, pattern, { write: true, requireApproval: false });
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /pending/);
  assert.deepEqual(f.writes, [{ sha: 'head1', state: 'pending' }]);
  f.statuses.head1 = [automatic];
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /no security-review success/);
});

test('fork verifier never writes: an approved sensitive head passes read-only', async () => {
  const f = fixture({ statuses: { head1: [approved] } });
  f.api.setStatus = async () => {
    throw new Error('read-only token');
  };
  f.api.comment = async () => {
    throw new Error('read-only token');
  };
  await checkPullRequest(f.api, prEvent, pattern, { write: false });
});

test('fork verifier cannot manufacture approval, including a reused automatic status', async () => {
  const f = fixture({ statuses: { head1: [{ ...approved, description: 'no security paths' }] } });
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern, { write: false }), /pending/);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.comments, []);
});

test('trusted initializer leaves a sensitive head pending without failing initialization', async () => {
  const f = fixture();
  await checkPullRequest(f.api, prEvent, pattern, { write: true, requireApproval: false });
  assert.deepEqual(f.writes, [{ sha: 'head1', state: 'pending' }]);
});

test('fork verifier passes docs-only status written by trusted initializer', async () => {
  const f = fixture({ files: ['docs/example.mdx'] });
  await checkPullRequest(f.api, prEvent, pattern, { write: true, requireApproval: false });
  await checkPullRequest(f.api, prEvent, pattern, { write: false });
  assert.equal(f.writes.length, 1);
  assert.equal(f.comments.length, 0);
});

test('the initializer cannot write to a PR or an issue, only the status (Dec 16)', () => {
  assert.doesNotMatch(initializerWorkflow, /(pull-requests|issues): write/);
  assert.match(
    initializerWorkflow,
    /^ {6}statuses: write\n(?: {6}#.*\n)* {6}pull-requests: read\n/m
  );
  assert.equal(typeof githubApi('o/r', 't').comment, 'undefined');
});

test('privileged initializer is confined to main, never the fork head or a base branch', () => {
  const initializer = initializerWorkflow;
  const request = readFileSync(
    new URL('../workflows/security-review-request.yml', import.meta.url),
    'utf8'
  );
  // GitHub refuses pull_request_target on public repos since Dec 2, 2026: main's copy
  // starts on workflow_run after the PR's security-review-request run, or on a dispatch.
  assert.doesNotMatch(initializer, /^ {2}(pull_request|pull_request_target):/m);
  assert.doesNotMatch(workflow, /^ {2}pull_request_target:/m);
  assert.match(initializer, /^ {2}workflow_run:\n {4}workflows: \[security-review-request\]$/m);
  assert.match(initializer, /ref: refs\/heads\/main$/m);
  assert.doesNotMatch(initializer, /pull_request.head|npm|pnpm/);
  assert.match(
    request,
    /^ {2}pull_request:\n {4}types: \[opened, synchronize, reopened, edited, labeled, unlabeled\]\n {4}branches: \[main\]$/m
  );
  assert.match(request, /^name: security-review-request$/m);
  assert.match(request, /^permissions: \{\}$/m);
});

test('docs-only fork verifier can beat initialization without a permanent red check', async () => {
  const f = fixture({ files: ['docs/example.mdx'] });
  f.api.setStatus = async () => {
    throw new Error('read-only token');
  };
  f.api.comment = async () => {
    throw new Error('read-only token');
  };
  await checkPullRequest(f.api, prEvent, pattern, { write: false });
  assert.match(await checkMergeGroup(f.api, groupEvent, pattern), /no security paths \(computed\)/);
});

test('all verifier runs are read-only, including same-repo PRs and merge groups', async () => {
  const f = fixture({ statuses: { head1: [approved], head2: [approved] } });
  f.api.setStatus = f.api.comment = async () => {
    throw new Error('write attempted');
  };
  await checkPullRequest(f.api, prEvent, pattern);
  await checkMergeGroup(f.api, groupEvent, pattern);
  const verifier = workflow.slice(workflow.indexOf('  security-gate:'));
  assert.match(
    verifier,
    /permissions:\n {6}checks: read\n {6}contents: read\n {6}statuses: read\n {6}pull-requests: read\n {6}issues: read\n/
  );
  assert.doesNotMatch(verifier, /github.sha|: write/);
  assert.match(
    verifier,
    /SECURITY_BASE_SHA: \$\{\{ github.event.pull_request.base.sha \|\| github.event.merge_group.base_sha \}\}/
  );
  assert.match(verifier, /ref: \$\{\{ env.SECURITY_BASE_SHA \}\}/);
  assert.doesNotMatch(verifier, /^ {4}if:/m);
});

/** Run `fn` with console.log captured; returns the lines it logged. */
async function logsOf(fn) {
  const logged = [];
  const log = console.log;
  console.log = (line) => logged.push(String(line));
  try {
    await fn();
  } finally {
    console.log = log;
  }
  return logged.filter((line) => line.startsWith('security-gate audit: '));
}

test('the initializer posts no PR comment; who set the status goes to the job log (Dec 16)', async () => {
  // The per-head "security-review = pending" comment read as a wait for Security:
  // 70 of 109 post-open signs Dec 2-16 followed a hold "waiting on Security".
  const f = fixture();
  f.api.comment = async () => {
    throw new Error('the gate must not comment on a PR');
  };
  const initialize = () =>
    checkPullRequest(f.api, prEvent, pattern, { write: true, requireApproval: false });
  const audits = await logsOf(async () => {
    await initialize();
    f.statuses.head1 = [{ ...approved, target_url: 'https://untrusted.example/FAKE_APPROVAL' }];
    await initialize();
  });
  assert.deepEqual(f.comments, []);
  assert.equal(audits.length, 2);
  assert.match(audits[0], /PR #1 security-review = pending on head1, set by github-actions\[bot\]/);
  assert.match(
    audits[1],
    /= success on head1, set by dorkos-security-review\[bot\], status id 123/
  );
  assert.doesNotMatch(audits.join('\n'), /untrusted|FAKE_APPROVAL/);
});

test('label-at-head: the initializer posts no PR comment either', async () => {
  const f = fixture({ labels: [] });
  f.api.comment = async () => {
    throw new Error('the gate must not comment on a PR');
  };
  const audits = await logsOf(() =>
    checkPullRequest(f.api, prEvent, pattern, {
      write: true,
      requireApproval: false,
      botUserId: '0',
    })
  );
  assert.deepEqual(f.comments, []);
  assert.equal(audits.length, 1);
  // Dec 16: nothing this job logs or notices may read as a wait.
  assert.doesNotMatch(
    readFileSync(new URL('./security-gate.mjs', import.meta.url), 'utf8'),
    /is waiting|label yet|not success yet|Security must approve/
  );
  assert.doesNotMatch(
    readFileSync(new URL('./security-gate.mjs', import.meta.url), 'utf8'),
    /api\.comment\(/
  );
});

test('a sensitive head gets a pending security-review that says it is not required', async () => {
  const f = fixture({ labels: [] });
  await checkPullRequest(f.api, prEvent, pattern, { write: true, requireApproval: false });
  const review = (f.statuses.head1 ?? []).find((s) => s.context === 'security-review');
  assert.equal(review?.state, 'pending');
  assert.equal(review?.description, NOT_REQUIRED);
  assert.equal(NOT_REQUIRED, 'Not required: pr-gates decides (cloud review or signed marker)');
});

/** Local model of GitHub selecting main's workflow, followed by base checkout.
 * Hosted rule selection and a real multi-entry queue remain promotion proofs.
 */
test('pinned-main fixture blocks a branch whose workflow and script both exit 0', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'security-gate-source-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        ...args,
      ],
      { cwd: dir, encoding: 'utf8' }
    ).trim();
  git('init', '-b', 'main');
  mkdirSync(join(dir, '.github/scripts'), { recursive: true });
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  const script = '.github/scripts/security-gate.mjs';
  const workflowPath = '.github/workflows/security-gate.yml';
  writeFileSync(join(dir, script), readFileSync(new URL('./security-gate.mjs', import.meta.url)));
  writeFileSync(
    join(dir, '.github/scripts/security-label-at-head.mjs'),
    readFileSync(new URL('./security-label-at-head.mjs', import.meta.url))
  );
  writeFileSync(
    join(dir, '.github/scripts/security-required-checks.mjs'),
    readFileSync(new URL('./security-required-checks.mjs', import.meta.url))
  );
  mkdirSync(join(dir, '.github/scripts/fixtures'), { recursive: true });
  for (const list of ['security-path-pattern.regex', 'security-deep-path-pattern.regex'])
    writeFileSync(
      join(dir, '.github/scripts/fixtures', list),
      readFileSync(new URL(`./fixtures/${list}`, import.meta.url))
    );
  writeFileSync(join(dir, workflowPath), workflow);
  git('add', '.');
  git('commit', '-qm', 'trusted main gate');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'candidate-exit-zero');
  writeFileSync(join(dir, script), 'process.exit(0);\n');
  writeFileSync(
    join(dir, workflowPath),
    'name: security-gate\non: [pull_request, merge_group]\njobs:\n  security-gate:\n    runs-on: ubuntu-latest\n    steps:\n      - run: exit 0\n'
  );
  git('add', '.');
  git('commit', '-qm', 'candidate replaces verifier and workflow');
  assert.equal(execFileSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' }), '');
  // The required-workflow rule selects this file from main, not candidate YAML.
  const trustedWorkflow = git('show', `main:${workflowPath}`);
  assert.match(trustedWorkflow, /ref: \$\{\{ env.SECURITY_BASE_SHA \}\}/);
  assert.doesNotMatch(
    trustedWorkflow.slice(trustedWorkflow.indexOf('  security-gate:')),
    /github.sha/
  );
  git('switch', '-q', '--detach', base);

  const writes = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    let data;
    if (req.url === '/graphql') {
      assert.doesNotMatch(JSON.parse(body).query, /mutation/);
      data = {
        data: {
          repository: {
            mergeQueue: { entries: { nodes: entries, pageInfo: { hasNextPage: false } } },
          },
        },
      };
    } else if (req.method !== 'GET') {
      writes.push(req.url);
      res.writeHead(403).end();
      return;
    } else if (/\/pulls\/1$/.test(req.url)) {
      data = { head: { sha: 'head1' }, base: { ref: 'main' }, changed_files: 1 };
    } else if (/\/pulls\/1\/files\?/.test(req.url)) {
      data = [{ filename: script }];
    } else if (/\/compare\/base\.\.\.group1\?/.test(req.url)) {
      data = {
        base_commit: { sha: 'base' },
        merge_base_commit: { sha: 'base' },
        files: [{ filename: script }],
      };
    } else if (/\/commits\/head1\/statuses\?/.test(req.url)) {
      data = [{ context: 'security-review', state: 'pending' }];
    } else {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const eventPath = join(dir, 'event.json');
  writeFileSync(eventPath, JSON.stringify(groupEvent));
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      cwd: dir,
      env: {
        GITHUB_REPOSITORY: 'owner/repo',
        GH_TOKEN: 'fixture-read-only',
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GITHUB_EVENT_NAME: 'merge_group',
        SECURITY_APPROVAL_BOT_USER_ID: String(botUserId),
        GITHUB_EVENT_PATH: eventPath,
      },
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /no security-review success on head1/);
  assert.deepEqual(writes, []);
});

test('old client-only PR without status passes computed and never writes', async () => {
  const f = fixture({ files: ['apps/client/src/old.ts'] });
  assert.equal(await checkPullRequest(f.api, prEvent, pattern), 'no security paths (computed)');
  assert.match(await checkMergeGroup(f.api, groupEvent, pattern), /no security paths \(computed\)/);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.comments, []);
});

test('old security PR without status fails pending without writing', async () => {
  const f = fixture({ files: ['apps/desktop/src/preload/index.ts'] });
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /pending on head1/);
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /pending Security approval/);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.comments, []);
});

test('computed clearance cannot override an explicit nonsensitive refusal', async () => {
  for (const state of ['pending', 'failure', 'error']) {
    const f = fixture({
      files: ['apps/client/src/old.ts'],
      statuses: { head1: [{ ...approved, state }] },
    });
    await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /pending/);
    await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /no security-review success/);
  }
});

test('missing-status PR fails on failed, truncated, capped or malformed file lists', async () => {
  const f = fixture({ files: ['apps/client/src/old.ts'] });
  f.api.files = async () => [];
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /Incomplete/);
  f.api.files = async () => {
    throw new Error('API failed');
  };
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /API failed/);
  f.api.files = async () => Array.from({ length: 3000 }, (_, i) => ({ filename: `docs/${i}.md` }));
  const original = f.api.pr;
  f.api.pr = async (n) => ({ ...(await original(n)), changed_files: 3000 });
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /Incomplete/);
  f.api.pr = original;
  f.api.files = async () => [{}];
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /invalid file list/);
});

test('queued sensitive head cannot borrow the later client-only PR file list', async () => {
  const f = fixture({ files: ['apps/client/src/later.ts'] });
  f.heads[1] = 'laterHead';
  f.api.files = async () => {
    throw new Error('Must not read mutable PR files');
  };
  const comparisons = [];
  f.api.compare = async (base, sha) => {
    comparisons.push([base, sha]);
    return {
      base_commit: { sha: base },
      merge_base_commit: { sha: base },
      files: [{ filename: 'apps/desktop/src/preload/index.ts' }],
    };
  };
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /pending Security approval/);
  assert.deepEqual(comparisons, [['base', 'group1']]);
  assert.deepEqual(f.writes, []);
});

test('queue comparison matches both sides of a rename', async () => {
  for (const files of [
    [{ filename: 'docs/moved.md', previous_filename: 'apps/desktop/src/preload/index.ts' }],
    [{ filename: 'apps/desktop/src/preload/index.ts', previous_filename: 'docs/moved.md' }],
  ]) {
    const f = fixture({ files: ['docs/old.md'] });
    f.api.compare = async (base) => ({
      base_commit: { sha: base },
      merge_base_commit: { sha: base },
      files,
    });
    await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /pending Security approval/);
  }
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
  ]) {
    const f = fixture({ files: ['docs/old.md'] });
    f.api.compare = async () => comparison;
    await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /Incomplete/);
  }
  const f = fixture();
  f.api.compare = async () => {
    throw new Error('Compare API failed');
  };
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /Compare API failed/);
});

test('a same-head base retarget during the files read re-runs on the new base (DOR-3680)', async () => {
  const f = fixture({ files: ['docs/a.md'] });
  const original = f.api.pr;
  const listed = f.api.files;
  let reads = 0;
  let fileReads = 0;
  f.api.files = async (n) => {
    fileReads += 1;
    return listed(n);
  };
  f.api.pr = async (n) => ({
    ...(await original(n)),
    base: { ref: ++reads === 1 ? 'main' : 'other' },
  });
  assert.equal(await checkPullRequest(f.api, prEvent, pattern), 'no security paths (computed)');
  // The old base's file list is never the one judged.
  assert.equal(fileReads, 2);
  // A head that moves is still refused.
  f.api.pr = async (n) => ({ ...(await original(n)), head: { sha: 'head9' } });
  await assert.rejects(checkPullRequest(f.api, prEvent, pattern), /head moved/);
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

test('later current PR head in queue snapshot cannot replace immutable queued diff', async () => {
  const f = fixture({ files: ['apps/client/src/later.ts'] });
  f.heads[1] = 'laterHead';
  f.api.queue = async () =>
    entries.map((entry, i) =>
      i === 0 ? { ...entry, pullRequest: { ...entry.pullRequest, headRefOid: 'laterHead' } } : entry
    );
  const comparisons = [];
  f.api.compare = async (base, sha) => {
    comparisons.push([base, sha]);
    return {
      base_commit: { sha: base },
      merge_base_commit: { sha: base },
      files: [{ filename: 'apps/desktop/src/preload/index.ts' }],
    };
  };
  f.api.files = async () => {
    throw new Error('Mutable PR files used');
  };
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /pending Security approval/);
  assert.deepEqual(comparisons, [['base', 'group1']]);
});

test('each queue entry compares its immutable base/head, not a cumulative or live PR diff', async () => {
  const f = fixture({ files: ['apps/client/src/a.ts'] });
  const comparisons = [];
  f.api.compare = async (base, head) => {
    comparisons.push([base, head]);
    return {
      base_commit: { sha: base },
      merge_base_commit: { sha: base },
      files: [{ filename: 'docs/a.md' }],
    };
  };
  await checkMergeGroup(f.api, groupEvent, pattern);
  assert.deepEqual(comparisons, [
    ['base', 'group1'],
    ['group1', 'group2'],
  ]);
});

test('queued comparison rejects a divergent or absent merge base', async () => {
  for (const merge_base_commit of [undefined, { sha: 'divergent' }]) {
    const f = fixture({ files: ['docs/a.md'] });
    f.api.compare = async (base) => ({ base_commit: { sha: base }, merge_base_commit, files: [] });
    await assert.rejects(
      checkMergeGroup(f.api, groupEvent, pattern),
      /Incomplete queued-head comparison/
    );
  }
});

// Compare lists at most 300 files. At that cap the gate reads the queued squash
// commit's own file list, page by page, from the same two immutable SHAs.
const docFiles = (n) => Array.from({ length: n }, (_, i) => ({ filename: `docs/${i}.md` }));
const queuedParent = { group1: 'base', group2: 'group1' };
function largeQueue(f, files, { compareFiles = files.slice(0, 300), commit } = {}) {
  const pages = [];
  f.api.compare = async (base) => ({
    base_commit: { sha: base },
    merge_base_commit: { sha: base },
    files: compareFiles,
  });
  f.api.commitPage = async (sha, page) => {
    pages.push([sha, page]);
    return {
      sha,
      parents: [{ sha: queuedParent[sha] }],
      files: files.slice((page - 1) * 100, page * 100),
      ...commit?.(sha, page),
    };
  };
  return pages;
}

test('a queued commit under 300 files is judged from compare alone', async () => {
  const f = fixture();
  const pages = largeQueue(f, docFiles(299), { compareFiles: docFiles(299) });
  assert.match(await checkMergeGroup(f.api, groupEvent, pattern), /no security paths \(computed\)/);
  assert.deepEqual(pages, []);
});

test('a queued commit at 300 or more files is read in full from its own commit', async () => {
  for (const [count, wantPages] of [
    [300, 4],
    [392, 4],
    [450, 5],
    // The last page short of GitHub's 3,000 cap ends the list without a 31st read.
    [2999, 30],
  ]) {
    const f = fixture();
    const pages = largeQueue(f, docFiles(count));
    assert.match(
      await checkMergeGroup(f.api, groupEvent, pattern),
      /PR #1: no security paths \(computed\)\nPR #2: no security paths \(computed\)/
    );
    // Pages run until a short one, for each entry's own head.
    assert.deepEqual(
      pages.filter(([sha]) => sha === 'group1').map(([, page]) => page),
      Array.from({ length: wantPages }, (_, i) => i + 1)
    );
    assert.ok(pages.some(([sha]) => sha === 'group2'));
  }
});

test('a security path past compare’s 300 files is caught', async () => {
  const files = docFiles(392);
  files[350] = { filename: 'apps/desktop/src/preload/index.ts' };
  const f = fixture();
  largeQueue(f, files);
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /pending Security approval/);
  // Both sides of a rename are matched there too.
  const renamed = docFiles(392);
  renamed[350] = { filename: 'docs/moved.md', previous_filename: 'apps/desktop/src/main.ts' };
  const g = fixture();
  largeQueue(g, renamed);
  await assert.rejects(checkMergeGroup(g.api, groupEvent, pattern), /pending Security approval/);
  // A removed file is a change too.
  const removed = docFiles(392);
  removed[350] = { filename: 'apps/desktop/src/main.ts', status: 'removed' };
  const h = fixture();
  largeQueue(h, removed);
  await assert.rejects(checkMergeGroup(h.api, groupEvent, pattern), /pending Security approval/);
});

test('a large queued commit logs counts only, never file names', async (t) => {
  const logged = [];
  t.mock.method(console, 'log', (line) => logged.push(String(line)));
  const f = fixture();
  largeQueue(f, docFiles(392));
  await checkMergeGroup(f.api, groupEvent, pattern);
  const reads = logged.filter((line) => line.startsWith('Queued commit'));
  assert.deepEqual(reads, [
    'Queued commit group1: 392 files over 4 pages',
    'Queued commit group2: 392 files over 4 pages',
  ]);
  assert.ok(logged.every((line) => !line.includes('docs/')));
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
    const f = fixture();
    largeQueue(f, files, { compareFiles: compareFiles ?? docFiles(300), commit });
    await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /Incomplete/);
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
    const f = fixture();
    largeQueue(f, files, { compareFiles: docFiles(300), ...opts });
    await assert.rejects(
      checkMergeGroup(f.api, groupEvent, pattern),
      new RegExp(`Incomplete queued-head file list \\(${reason}\\)`)
    );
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
    const f = fixture();
    largeQueue(f, docFiles(392), { commit });
    await assert.rejects(
      checkMergeGroup(f.api, groupEvent, pattern),
      /Incomplete queued-head file list/
    );
  }
});

test('a large queued commit refuses at 3,000 files, GitHub’s cap on a commit’s list', async () => {
  const f = fixture();
  const pages = largeQueue(f, docFiles(3000));
  await assert.rejects(
    checkMergeGroup(f.api, groupEvent, pattern),
    /Incomplete queued-head file list/
  );
  assert.ok(pages.every(([, page]) => page <= 30));
});

test('a large queued commit refuses when the commit API errors', async () => {
  const f = fixture();
  largeQueue(f, docFiles(392));
  const listed = f.api.commitPage;
  f.api.commitPage = async (sha, page) => {
    if (page === 2) throw new Error('GitHub API 502 at /repos/owner/repo/commits/group1');
    return listed(sha, page);
  };
  await assert.rejects(checkMergeGroup(f.api, groupEvent, pattern), /GitHub API 502/);
});

test('a large queued commit still refuses a compare with the wrong base', async () => {
  const f = fixture();
  const pages = largeQueue(f, docFiles(392));
  f.api.compare = async () => ({
    base_commit: { sha: 'other' },
    merge_base_commit: { sha: 'other' },
    files: docFiles(300),
  });
  await assert.rejects(
    checkMergeGroup(f.api, groupEvent, pattern),
    /Incomplete queued-head comparison/
  );
  assert.deepEqual(pages, []);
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

test('only the newest exact-head App success authorizes a sensitive diff', async () => {
  for (const statuses of [
    { head1: [{ ...approved, creator: { login: 'person' } }] },
    { other: [approved] },
    { head1: [{ ...approved, creator: { login: 'person' } }, approved] },
    {
      head1: [{ ...approved, creator: { login: 'dorkos-security-review-similar[bot]', id: 999 } }],
    },
  ]) {
    const { api } = fixture({ statuses });
    await assert.rejects(checkPullRequest(api, prEvent, pattern));
    const queued = fixture({ statuses: { head2: [approved], ...statuses } });
    await assert.rejects(checkMergeGroup(queued.api, groupEvent, pattern));
  }
  const { api } = fixture({ statuses: { head1: [approved], head2: [approved] } });
  await checkPullRequest(api, prEvent, pattern);
  await assert.rejects(runPullRequest(api, prEvent, pattern, { botUserId: 0 }));
  await assert.rejects(runPullRequest(api, prEvent, pattern));
});
