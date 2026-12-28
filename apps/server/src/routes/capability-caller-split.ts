/**
 * Decide which side of a person-or-agent door a request is on (DOR-4978), for a capability that
 * declares `callerSplit` (`services/core/capabilities/caller-split/declaration.ts`).
 *
 * Who counts as a person is the one rule the hand routes used, `trustedCaller`: no agent identity
 * (a revoked one included), no approval token, and, once this DorkOS has an owner, a browser
 * session, so never a program's key. Its marker stops here: the mount hands the registry the side,
 * never the marker, so no handler can read it as "already approved".
 *
 * The dispatcher asks on every invocation. A held call's commit is another invocation, with the
 * confirming request's facts, so the confirm is decided afresh.
 *
 * @module routes/capability-caller-split
 */
import type { RequestFacts } from '../http/request-facts.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { presentsProgramCredential } from '../lib/http/program-credential.js';
import { readCallerAuthority } from '../lib/caller-authority.js';
import { personSessionRequired } from '../services/core/auth/gate-policy.js';
import { trustedCaller, type CapabilityDefinition } from '../services/core/capabilities/index.js';
import {
  mintCallerSplitPass,
  type CallerSplit,
  type CallerSplitPass,
} from '../services/core/capabilities/caller-split/side.js';

/**
 * The split pass for one invocation, or nothing for a capability that declares no split.
 *
 * | Who, and which door | Held | Runs on its path |
 * | --- | --- | --- |
 * | A person, on the path | the hold (with no owner yet, it runs) | it runs |
 * | A person, by id | the hold (with no owner yet, a card every time) | the card |
 * | An agent or a program's key | its card | its card |
 * | Anyone else (nobody proven) | the agent's card | by id, a card every time |
 *
 * `held-when-shown` reads as Held: which of a person's calls waits is the hold's own `when`.
 *
 * @param capability - The capability being invoked.
 * @param facts - The request that runs the call: the confirming one, when a held call commits.
 * @param rest - Whether it came through the capability's own REST path.
 */
export function callerSplitFor(
  capability: Pick<CapabilityDefinition, 'callerSplit'> | undefined,
  facts: RequestFacts,
  rest: boolean
): { readonly callerSplitPass?: CallerSplitPass } {
  const declared = capability?.callerSplit;
  if (!declared) return {};
  const pass = (split: CallerSplit) => ({ callerSplitPass: mintCallerSplitPass(split) });
  const person = trustedCaller(readCallerAuthority(facts)) !== undefined;
  if (declared.person === 'runs-on-path')
    return pass({ side: person && rest ? 'person' : 'agent' });
  // A proven person whose session nobody asked for: none can exist, since there is no owner yet.
  const noOwner = !personSessionRequired(facts);
  if (person && !noOwner) return pass({ side: 'person' });
  if (person && rest) return pass({ side: 'person', noOwner: true });
  // By id, a caller that named no agent and showed no key may be a person nobody can confirm, so
  // it is asked about every time: it never takes an agent's unasked path.
  const named = presentsAgentIdentity(facts) || presentsProgramCredential(facts);
  return pass({ side: 'agent', ...(rest || named ? {} : { asksEveryTime: true }) });
}
