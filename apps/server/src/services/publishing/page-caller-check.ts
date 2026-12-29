/**
 * The one caller check every `page.*` capability starts with. The `page` domain
 * wraps its whole list with {@link withPageCallerCheck} (`index.ts`), so a
 * capability added to the domain has the check without naming it.
 *
 * It asks `memberMay` about the named action `pages.use` (spec `member-checks`
 * §8.5) for the account a call carries (`context.userId`). When the answer is
 * no, `page.list` answers an empty list, and every other capability answers
 * `not_found`, as for a missing page. A call that carries no account, such as
 * an agent's own turn, goes on to the capability's own rules.
 *
 * @module services/publishing/page-caller-check
 */
import type { CapabilityDefinition } from '../core/capabilities/capability-definition.js';
import type { CapabilityInvocationContext } from '../core/capabilities/registry.js';
import { memberDirectory } from '../core/member-checks/member-directory.js';
import { capabilityCaller, memberMay } from '../core/member-checks/member-gate.js';
import { pageNotFound } from './publishing-refusals.js';

/**
 * Whether the page actions answer a call. The member is resolved here, from the
 * account alone, so the handler and the approval card's read ask the same way.
 */
function answersCaller({
  userId,
  space,
}: Pick<CapabilityInvocationContext, 'userId' | 'space'>): boolean {
  if (userId === undefined) return true;
  if (space === undefined) return false;
  const answer = memberDirectory().memberOf(capabilityCaller({ userId }), space, 'read');
  const member = 'notAMember' in answer ? 'outside' : answer;
  return memberMay({ userId, space, member }, 'pages.use');
}

/**
 * A page capability with the caller check in front of its handler, and in front
 * of the read that names the page on an approval card. A refusal made before the
 * permission gate keeps the check's answer too: a call it says no to hears
 * `not_found`, never the capability's own reason.
 *
 * @param capability - The capability as declared.
 */
export function withPageCallerCheck(capability: CapabilityDefinition): CapabilityDefinition {
  const { describeApprovalSubject, refuseEarly } = capability;
  return {
    ...capability,
    ...(describeApprovalSubject
      ? {
          describeApprovalSubject: async (deps, input, context) =>
            answersCaller(context) ? describeApprovalSubject(deps, input, context) : undefined,
        }
      : {}),
    ...(refuseEarly
      ? {
          refuseEarly: async (deps, input, context) => {
            try {
              await refuseEarly(deps, input, context);
            } catch (refusal) {
              throw answersCaller(context) ? refusal : pageNotFound();
            }
          },
        }
      : {}),
    invoke: async (deps, input, context) => {
      if (answersCaller(context)) return capability.invoke(deps, input, context);
      if (capability.id === 'page.list') return { items: [], nextCursor: null };
      throw pageNotFound();
    },
  };
}
