/** The main-branch ruleset whose required checks date Security labels. */
export const REQUIRED_RULESET_NAME = 'main: merge queue';

/** Required checks that re-run on a label event, so they cannot date that label. */
export const LABEL_RERUN_CONTEXTS = [
  'security-gate',
  'fragment-present',
  'no-fragment-under-skip-label',
  'not-held',
  'pr-gates',
];

const PASSED_CHECK_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);

/** Whether one check run or status result is a pass. */
function passed(result) {
  return result.kind === 'check'
    ? result.value.status === 'completed' && PASSED_CHECK_CONCLUSIONS.has(result.value.conclusion)
    : result.value.state === 'success';
}

/**
 * Find the last passing required result at one exact head. Every missing,
 * unfinished, failed or unreadable result refuses.
 *
 * Each check is dated by when its result last changed to a pass: the first of
 * the unbroken run of passes that ends in its newest result. A later re-run
 * that passes again changes nothing a reviewer saw, so it never makes a label
 * look older than the checks (Dec 8, #5105: every relabel re-ran an old
 * release-window run, which then passed after the label each time). Pass
 * every attempt (`check-runs?filter=all`), or only the newest is seen.
 */
export function lastRequiredCheck({ contexts, checkRuns, statuses, sha }) {
  if (!Array.isArray(contexts) || !contexts.length)
    return { passed: false, reason: 'required check list is empty' };
  if (!Array.isArray(checkRuns) || !Array.isArray(statuses))
    return { passed: false, reason: `cannot read required checks at ${sha}` };

  const required = contexts.filter((context) => !LABEL_RERUN_CONTEXTS.includes(context));
  if (!required.length)
    return { passed: false, reason: 'no required checks remain after label re-runs' };

  const finished = [];
  for (const context of required) {
    const results = [
      ...checkRuns
        .filter((run) => run?.name === context)
        .map((run) => ({
          kind: 'check',
          value: run,
          at: run.status === 'completed' ? run.completed_at : run.started_at,
        })),
      ...statuses
        .filter((status) => status?.context === context)
        .map((status) => ({ kind: 'status', value: status, at: status.created_at })),
    ];
    if (!results.length)
      return { passed: false, reason: `${context} has not reported at ${sha}`, name: context };
    if (results.some((result) => Number.isNaN(Date.parse(result.at))))
      return {
        passed: false,
        reason: `cannot read when ${context} reported at ${sha}`,
        name: context,
      };

    // On a tie, a result that is not a pass sorts last, so it counts as the newest.
    results.sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at) || Number(!passed(a)) - Number(!passed(b))
    );
    const newest = results[results.length - 1];
    if (
      (newest.kind === 'check' && newest.value.status !== 'completed') ||
      (newest.kind === 'status' && newest.value.state === 'pending')
    )
      return { passed: false, reason: `${context} has not finished at ${sha}`, name: context };
    if (!passed(newest))
      return { passed: false, reason: `${context} did not pass at ${sha}`, name: context };
    let turnedGreen = results.length - 1;
    while (turnedGreen > 0 && passed(results[turnedGreen - 1])) turnedGreen -= 1;
    finished.push({ at: results[turnedGreen].at, name: context });
  }

  const latest = finished.reduce((last, result) =>
    Date.parse(result.at) > Date.parse(last.at) ? result : last
  );
  return { passed: true, reason: 'required checks passed', ...latest };
}
