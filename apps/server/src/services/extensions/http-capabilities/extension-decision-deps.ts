/**
 * What the mini app decision doors on `/api/extension-decisions` read (DOR-4978): the list
 * (`extension-decision-list-capability.ts`) and a person's answers
 * (`extension-decision-answer-capabilities.ts`).
 *
 * @module services/extensions/http-capabilities/extension-decision-deps
 */
import type { CapabilityDeps } from '../../core/capabilities/capability-definition.js';
import type { ActivityService } from '../../record/activity/activity-service.js';
import type { ActivityActor } from '../../record/activity/activity-actor.js';

/** What the decision doors read. */
export interface ExtensionDecisionListDeps {
  /** The extension manager whose first start is waited for; absent when none runs here. */
  readonly manager?: object;
  /** The Activity feed an accepted offer's settings change is recorded in. */
  readonly activity?: Pick<ActivityService, 'emit'>;
  /** How the feed names the person, the only one who answers. */
  readonly personActor?: () => ActivityActor;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The mini app decisions on `/api/extension-decisions` (DOR-4978). */
    extensionDecisionListDeps?: ExtensionDecisionListDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
export function decisionListDepsOf(deps: CapabilityDeps): ExtensionDecisionListDeps {
  if (!deps.extensionDecisionListDeps) throw new Error('The decision list is unavailable.');
  return deps.extensionDecisionListDeps;
}
