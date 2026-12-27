/**
 * The `package-source` caller bar (`http.callerBar: 'package-source'`): who may change where
 * packages come from (`marketplace.add_source` and `marketplace.remove_source`). The mount runs it
 * (`routes/capability-person-bars.ts`) on `/api/marketplace/sources` and by id alike, so both doors
 * give every caller the same status, code and sentence, in the same order:
 *
 * 1. The person's session: a caller that names no machine and lacks it is told where in the app
 *    to do this (`person_only`).
 * 2. `resolveDecisionAuthority`: an agent or an approval token is refused in the sentence written
 *    for a model (`operator_only`).
 * 3. This computer: the person changes a source only here (`operator_only`).
 *
 * It decides only on the real inbound request it is handed, so below the mount a capability behind
 * it is refused (`context/owner-authority.ts`).
 *
 * @module lib/http/package-source-bar
 */
import type { PackageSourceWrite } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';
import { problemBody } from '@dorkos/http-kit';
import type { RequestFacts } from '../../http/request-facts.js';
import { APPROVAL_TOKEN_HEADER } from '../../services/core/capabilities/index.js';
import { resolveDecisionAuthority } from '../../services/core/approvals/index.js';
import { isAtThisComputer, personSessionRequired } from '../../services/core/auth/gate-policy.js';
import {
  describeMarketplaceSourceRefusal,
  marketplaceSourceNeedsApp,
} from '../../services/marketplace/sources/source-write-policy.js';
import { readCallerAuthority } from '../caller-authority.js';
import { notePersonSessionMissing } from '../person-without-session.js';
import { presentsAgentIdentity } from './agent-identity-header.js';

/**
 * Refuse a package-source write unless the caller is the person, at this computer.
 *
 * @param facts - The real inbound request's facts.
 * @param action - Which write, for the sentence.
 * @returns The refusal's problem, or `undefined` when the caller may go on.
 */
export function refuseUntrustedSourceWrite(
  facts: RequestFacts,
  action: PackageSourceWrite
): Problem | undefined {
  // A key is a program, never the person (DOR-3330): once an owner exists,
  // only their session changes a source, and anything else is told where.
  const namesAMachine =
    presentsAgentIdentity(facts) || facts.headers[APPROVAL_TOKEN_HEADER] !== undefined;
  if (!namesAMachine && facts.user?.credential !== 'cookie' && personSessionRequired(facts)) {
    if (!facts.user) notePersonSessionMissing(facts);
    return problemBody('person_only', { detail: marketplaceSourceNeedsApp(action) });
  }
  if (!resolveDecisionAuthority(readCallerAuthority(facts)).allowed) {
    return problemBody('operator_only', { detail: describeMarketplaceSourceRefusal(action) });
  }
  // A person; package sources are a front-door setting, so they change only
  // at this computer (DOR-2969). With no owner yet, locality alone.
  if (isAtThisComputer(facts)) return undefined;
  return problemBody('operator_only', {
    detail: 'Change where packages come from on the computer DorkOS runs on.',
  });
}
