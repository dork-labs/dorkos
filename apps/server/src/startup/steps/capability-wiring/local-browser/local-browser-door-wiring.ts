/**
 * The Agent browser's human controls on the capability mount (DOR-4978), wired with what the
 * doors may not import themselves: the test that tells a browser refusal from any other error,
 * and the audit trail's writer for the removals' Activity rows.
 *
 * @module startup/steps/capability-wiring/local-browser/local-browser-door-wiring
 */
import { localBrowserDoorDepsOf } from '../../../../services/core/runtime-doors/local-browser/local-browser-door-deps.js';
import { recordAudit } from '../../../../services/record/audit/audit-trail.js';
import { LocalBrowserError } from '../../../../services/session/local-browser/errors.js';

/**
 * The doors' deps, as the capability step spreads them in.
 *
 * @param browser - The browser service.
 * @param profiles - The profiles and their sharing rules, once the profile store started.
 */
export function wireLocalBrowserDoors(
  browser: Parameters<typeof localBrowserDoorDepsOf>[0],
  profiles: Parameters<typeof localBrowserDoorDepsOf>[1]
): ReturnType<typeof localBrowserDoorDepsOf> {
  return localBrowserDoorDepsOf(browser, profiles, {
    refusalOf: (error) => (error instanceof LocalBrowserError ? error : undefined),
    audit: (input) => {
      recordAudit(input);
    },
  });
}
