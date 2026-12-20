// The deprecation schedule, read one way for two callers: the
// `dorkos/deprecated-removal` lint rules, and the daily release's cut
// (scripts/release-checks/deprecations-due.ts), which refuses a version at
// which a marker falls due (DOR-5744). Plain ESM with no imports: the cut's
// plan job runs it from a sparse checkout with nothing installed.

/**
 * Read a release version; a missing patch means zero.
 *
 * @param {string} value - A version such as `0.157` or `0.157.2`.
 * @returns {number[] | null} `[major, minor, patch]`, or null when it is not one.
 */
export function parseVersion(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/.exec(value);
  if (!match) return null;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return parts.every(Number.isSafeInteger) ? parts : null;
}

/**
 * Compare release versions numerically, including patch releases.
 *
 * @param {number[]} left - A parsed version.
 * @param {number[]} right - A parsed version.
 * @returns {number} Negative, zero or positive, as `left` is below, at or above `right`.
 */
export function compareVersions(left, right) {
  for (let index = 0; index < 3; index++) {
    const difference = left[index] - right[index];
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Every `@deprecated` tag in the value of one block comment (the text between
 * its opening slash-star and closing star-slash). Only a value that starts
 * with `*` is a JSDoc comment; callers check that.
 *
 * @param {string} commentValue - The comment's value.
 * @returns {IterableIterator<RegExpMatchArray>} Each tag; group 1 is the text after it on its line.
 */
export function deprecatedTags(commentValue) {
  return commentValue.matchAll(/(?:^|\r?\n)[ \t]*\*?[ \t]*@deprecated\b([^\r\n]*)/g);
}

/**
 * Read `since 0.x, remove in 0.y` from the text after a `@deprecated` tag.
 *
 * @param {string} tagText - Group 1 of a {@link deprecatedTags} match.
 * @returns {{ removal: number[], removalText: string } | null} The removal
 *   version, or null when the schedule is missing, malformed or not later
 *   than its since version.
 */
export function readSchedule(tagText) {
  const schedule =
    /^\s*since (\d+\.\d+(?:\.\d+)?), remove in (\d+\.\d+(?:\.\d+)?)(?=\s|$|[,;)]|\.(?:\s|$))/.exec(
      tagText
    );
  const since = schedule && parseVersion(schedule[1]);
  const removal = schedule && parseVersion(schedule[2]);
  if (!since || !removal || compareVersions(removal, since) <= 0) return null;
  return { removal, removalText: schedule[2] };
}

/**
 * Whether a removal is due (an error) at a version: the version has reached it.
 *
 * @param {number[]} current - The parsed version being checked.
 * @param {number[]} removal - The parsed removal version.
 * @returns {boolean} True when `current` is at or past `removal`.
 */
export function isDue(current, removal) {
  return compareVersions(current, removal) >= 0;
}

/**
 * Whether the early-warning rule warns: the two minor versions before the
 * deadline, within the removal major (N.0 has none; N.1 warns only in N.0.x).
 *
 * @param {number[]} current - The parsed version being checked.
 * @param {number[]} removal - The parsed removal version.
 * @returns {boolean} True inside the warning window.
 */
export function isApproaching(current, removal) {
  return (
    compareVersions(current, removal) < 0 &&
    compareVersions(current, [removal[0], Math.max(0, removal[1] - 2), 0]) >= 0
  );
}
