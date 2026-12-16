import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { pullRequestToJudge } from './security-verdict-target.mjs';

const REPO = 'example-org/example-repo';
const BRANCH = 'fix/thing';
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

/** A fake GitHub: each PR number reads as `prs[number]`; `reads` records each read. */
function fakeApi(prs = { 7: live() }) {
  const reads = [];
  return {
    reads,
    pr: async (number) => {
      reads.push(number);
      return prs[number];
    },
  };
}

function live({ number = 7, sha = NEW, ref = BRANCH, repo = REPO, base = 'main' } = {}) {
  return { number, head: { sha, ref, repo: { full_name: repo } }, base: { ref: base } };
}

const listed = (number, base = 'main', sha = OLD) => ({
  number,
  head: { sha, ref: BRANCH },
  base: { ref: base },
});

const finished = (overrides = {}) => ({
  workflow_run: {
    event: 'pull_request',
    head_sha: OLD,
    head_branch: BRANCH,
    head_repository: { full_name: REPO },
    pull_requests: [listed(7)],
    ...overrides,
  },
});

describe('workflow_run: the PR whose request run finished', () => {
  test('judges the live head, not the head the late request run named', async () => {
    // Request runs finish out of order: this one ran at OLD, the PR is at NEW now.
    const api = fakeApi();
    const target = await pullRequestToJudge(api, 'workflow_run', finished(), REPO);
    assert.equal(target.pull_request.number, 7);
    assert.equal(target.pull_request.head.sha, NEW);
    assert.deepEqual(api.reads, [7]);
  });

  test('picks the PR into main when the branch has PRs into other bases', async () => {
    const api = fakeApi({ 7: live(), 8: live({ number: 8, base: 'release/x' }) });
    const run = finished({ pull_requests: [listed(8, 'release/x'), listed(7)] });
    const target = await pullRequestToJudge(api, 'workflow_run', run, REPO);
    assert.equal(target.pull_request.number, 7);
    assert.deepEqual(api.reads, [7]);
  });

  test('a branch with PRs only into other bases is skipped without a read', async () => {
    const api = fakeApi();
    const run = finished({ pull_requests: [listed(8, 'release/x')] });
    const target = await pullRequestToJudge(api, 'workflow_run', run, REPO);
    assert.match(target.skip, /no same-repo pull request into main/);
    assert.deepEqual(api.reads, []);
  });

  test('a fork (no PR in the payload) is skipped without a read', async () => {
    const api = fakeApi();
    const run = finished({ pull_requests: [] });
    const target = await pullRequestToJudge(api, 'workflow_run', run, REPO);
    assert.match(target.skip, /no same-repo pull request/);
    assert.deepEqual(api.reads, []);
  });

  test('a PR that is no longer this branch in this repository is skipped', async () => {
    for (const pr of [live({ ref: 'other/branch' }), live({ repo: 'someone/fork' })]) {
      const target = await pullRequestToJudge(fakeApi({ 7: pr }), 'workflow_run', finished(), REPO);
      assert.match(target.skip, /no longer this run's branch/);
    }
  });

  test('a request run from another repository is skipped without a read', async () => {
    const api = fakeApi();
    const run = finished({ head_repository: { full_name: 'someone/fork' } });
    const target = await pullRequestToJudge(api, 'workflow_run', run, REPO);
    assert.match(target.skip, /another repository/);
    assert.deepEqual(api.reads, []);
  });

  test('a request run from any other event is skipped', async () => {
    const run = finished({ event: 'push' });
    const target = await pullRequestToJudge(fakeApi(), 'workflow_run', run, REPO);
    assert.match(target.skip, /came from push/);
  });
});

describe('workflow_dispatch: judge a named PR again with no push, pinned to its head', () => {
  test('judges the PR it names when its head is the sha given', async () => {
    const api = fakeApi();
    const inputs = { pr: ' 7 ', sha: ` ${NEW} ` };
    const target = await pullRequestToJudge(api, 'workflow_dispatch', { inputs }, REPO);
    assert.equal(target.pull_request.number, 7);
    assert.equal(target.pull_request.head.sha, NEW);
    assert.deepEqual(api.reads, [7]);
  });

  test('a PR that moved past the sha given is not judged', async () => {
    const inputs = { pr: '7', sha: OLD };
    const target = await pullRequestToJudge(fakeApi(), 'workflow_dispatch', { inputs }, REPO);
    assert.match(target.skip, /not a{40}; nothing judged/);
  });

  for (const pr of ['', '0', '-1', '7; echo', '1e3', 'abc']) {
    test(`refuses pr '${pr}'`, async () => {
      const api = fakeApi();
      await assert.rejects(
        pullRequestToJudge(api, 'workflow_dispatch', { inputs: { pr, sha: NEW } }, REPO),
        /needs a pull request number/
      );
      assert.deepEqual(api.reads, []);
    });
  }

  for (const sha of [undefined, '', 'main', NEW.slice(0, 7), NEW.toUpperCase(), `${NEW}0`]) {
    test(`refuses sha '${sha}'`, async () => {
      const api = fakeApi();
      await assert.rejects(
        pullRequestToJudge(api, 'workflow_dispatch', { inputs: { pr: '7', sha } }, REPO),
        /needs the full head sha/
      );
      assert.deepEqual(api.reads, []);
    });
  }
});

test('any other event is an error, never a guess', async () => {
  await assert.rejects(
    pullRequestToJudge(fakeApi(), 'pull_request_target', {}, REPO),
    /no pull request to judge/
  );
});
