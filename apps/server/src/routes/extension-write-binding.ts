/**
 * Who may write an extension's data, secrets and settings (DOR-3066, the
 * interim Security agreed).
 *
 * These routes take the extension id from the URL, and nothing tied a write to
 * the extension that made it: any page code, or with login off any local
 * program, could write another extension's blob or secrets. Two bars now:
 *
 * - **An extension speaks for itself only.** The extension API stamps every
 *   write with {@link EXTENSION_ID_HEADER}. A write carrying it must name the
 *   extension in the URL, or it is refused.
 * - **Every write needs a person or an agent.** The Settings UI and an
 *   agent that identifies itself (DOR-1801: agents may set an extension's
 *   secrets) send no stamp; an extension's own write runs in the person's page
 *   and carries their cookie. So with login on a write needs a session cookie
 *   or an agent identity, stamp or no stamp, and a bare local call with only a
 *   key is refused even if it names an extension. With login off nothing can
 *   tell the cockpit from a local program (DOR-505); turning on login closes
 *   that.
 *
 * **The header may only refuse.** A request without it reads as the DorkOS app's own, so it never
 * proves which mini app is calling, and nothing may be allowed because of it.
 *
 * The capability mount runs it as the `mini-app` bar's `own-write` door (`routes/mini-app-bar.ts`).
 *
 * @module routes/extension-write-binding
 */
import type { RequestFacts } from '../http/request-facts.js';
import { requireOperatorCookieUnderLogin } from '../lib/caller-authority.js';
import { problemBody } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';

/** The header the extension API stamps on every write it makes for an extension. */
export const EXTENSION_ID_HEADER = 'x-dorkos-extension';

/**
 * Decide whether this caller may write extension `id`'s data, secrets or
 * settings.
 *
 * @param facts - The request's facts.
 * @param id - The extension id from the URL.
 * @param isLoginEnabled - Optional login-state lookup for tests.
 * @returns The refusal to answer with, or `undefined` when the write may go on.
 */
export function assessExtensionWrite(
  facts: RequestFacts,
  id: string,
  isLoginEnabled?: () => boolean
): Problem | undefined {
  const claimed = facts.headers[EXTENSION_ID_HEADER];
  if (claimed !== undefined && claimed !== id) {
    return problemBody('forbidden', {
      detail: `Not saved. Another extension can’t change ${id}’s data.`,
    });
  }
  // A VERIFIED agent identity, not merely the header: a key holder who adds a
  // made-up `X-DorkOS-Agent` must not step around the cookie bar.
  if (facts.agentIdentity !== undefined) return undefined;
  const refusal = requireOperatorCookieUnderLogin(
    facts,
    'an extension’s data, secrets or settings',
    isLoginEnabled
  );
  if (!refusal) return undefined;
  return problemBody('person_only', { detail: `${refusal.error}.` });
}
