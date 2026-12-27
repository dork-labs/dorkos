/**
 * The rule for `DORKOS_PUBLISH_URL`, DorkOS Publish's origin (spec
 * `publish-and-share` §13): the account's key is sent there as a bearer token
 * on every call, so it must be `https:`. Plain `http:` is allowed only for
 * this computer (`localhost`, `127.0.0.1`), where a developer runs the
 * service, and under `DORKOS_TEST_RUNTIME`.
 *
 * WHY IT IS HERE. `env.ts` reads it at boot on both sides of the computer wall
 * (spec `computer-side-starts-alone`, C23b), so it may not live in the space
 * side's publishing service. It is pure: no imports, no I/O and no state.
 *
 * @module lib/publishing/publish-url
 */

/** The hosts plain `http:` may name. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * What a refused value is told, at boot.
 *
 * @internal Exported for testing.
 */
export const PUBLISH_URL_MESSAGE =
  'must be an https:// URL (http:// only for localhost or 127.0.0.1, or under DORKOS_TEST_RUNTIME)';

/**
 * Why a `DORKOS_PUBLISH_URL` value is refused, or `undefined` when it may be used.
 *
 * @param value - The variable, when set.
 * @param testRuntime - Whether `DORKOS_TEST_RUNTIME` is on.
 */
export function publishUrlRefusal(
  value: string | undefined,
  testRuntime: boolean
): string | undefined {
  if (value === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return PUBLISH_URL_MESSAGE;
  }
  if (url.protocol === 'https:') return undefined;
  const plainAllowed = testRuntime || LOCAL_HOSTS.has(url.hostname);
  return url.protocol === 'http:' && plainAllowed ? undefined : PUBLISH_URL_MESSAGE;
}
