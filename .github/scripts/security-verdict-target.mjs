/**
 * Which pull request a `security-review` verdict run judges, when the run did not
 * start from a pull request event (Dec 8, 2026).
 *
 * Since Dec 2, 2026 GitHub refuses to start `pull_request_target` workflows on a
 * public repository unless an Actions policy allows them, so every run of the old
 * trigger ended in `startup_failure` and no PR got a `security-review` verdict.
 * The verdict now starts two ways, both of which run main's copy of the workflow:
 *
 * - `workflow_run`, after a PR's `security-review-request` run finishes. That
 *   workflow is the PR's own copy and does nothing; only its finishing matters.
 *   The payload names the branch it ran on and the same-repo PRs from it.
 * - `workflow_dispatch` with a PR number and its full head sha, to judge a PR
 *   again with no new push (`gh workflow run security-review-initialize.yml
 *   -f pr=<number> -f sha=<head sha>`). A PR whose head is not that sha is not judged.
 *
 * The event only says WHICH PR. The PR is then read live through the API and
 * judged at its head as it is now, never at the head the event named: request
 * runs finish out of order, so a run for an older event can start last, and it
 * must still judge the newest state. `verdictForPullRequest` writes nothing if
 * the head moves while it reads.
 *
 * @module security-verdict-target
 */

const PR_NUMBER = /^[1-9][0-9]*$/;
const HEAD_SHA = /^[0-9a-f]{40}$/;
const MAIN = 'main';

/**
 * The `{ pull_request }` event shape `verdictForPullRequest` takes, read live, or
 * `{ skip }` with why nothing is judged.
 *
 * @param {object} api The GitHub client (`api.pr(number)`).
 * @param {string} eventName `GITHUB_EVENT_NAME`.
 * @param {object} event The event payload.
 * @param {string} repository `GITHUB_REPOSITORY`, `owner/name`.
 * @returns {Promise<{pull_request: object} | {skip: string}>}
 */
export async function pullRequestToJudge(api, eventName, event, repository) {
  if (eventName === 'workflow_dispatch') {
    const input = String(event.inputs?.pr ?? '').trim();
    if (!PR_NUMBER.test(input)) {
      throw new Error(`workflow_dispatch needs a pull request number, got '${input.slice(0, 40)}'`);
    }
    // Pinned to the head the person checked: a dispatch never judges a version they did not name.
    const sha = String(event.inputs?.sha ?? '').trim();
    if (!HEAD_SHA.test(sha)) {
      throw new Error(`workflow_dispatch needs the full head sha, got '${sha.slice(0, 40)}'`);
    }
    const pr = await api.pr(Number(input));
    if (pr.head?.sha !== sha) {
      return { skip: `PR #${input} is at ${pr.head?.sha}, not ${sha}; nothing judged` };
    }
    return { pull_request: pr };
  }
  if (eventName === 'workflow_run') {
    const run = event.workflow_run ?? {};
    if (run.event !== 'pull_request') return { skip: `the request run came from ${run.event}` };
    // The workflow's `if:` already drops runs from another repository; this repeats it.
    if (run.head_repository?.full_name !== repository) {
      return { skip: 'the request run came from another repository' };
    }
    // Every open same-repo PR from the run's branch is listed, whatever its base.
    // Only one into main is judged here. A fork's runs list none; a dispatch judges it.
    const listed = (run.pull_requests ?? []).find(
      (pr) => pr.base?.ref === MAIN && PR_NUMBER.test(String(pr.number))
    );
    if (!listed) return { skip: `no same-repo pull request into ${MAIN} from this run` };
    const pr = await api.pr(listed.number);
    // The payload is only a pointer: the live PR must still be that branch, in this repository.
    if (pr.head?.repo?.full_name !== repository || pr.head?.ref !== run.head_branch) {
      return { skip: `PR #${listed.number} is no longer this run's branch` };
    }
    return { pull_request: pr };
  }
  throw new Error(`no pull request to judge on ${eventName}`);
}
