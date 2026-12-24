/**
 * Keeping DorkOS credits out of the project a chat's folder is in: the "Don't use credits in
 * this project" answer on a refused credits turn (ADR 261001-000811), as the capability the
 * mount serves on `POST /api/runtimes/claude-code/project-accounts/without-credits` (DOR-4978,
 * once a hand route in `routes/runtimes-account-eligibility.ts`).
 *
 * **Only a person writes it** (`http.callerBar: 'person'`, the same person bar and words as the
 * account-rule routes that stay by hand), on the REST path and on `/invoke`, before the input is
 * read. It only narrows where an account may work (credits is never a listed account), so
 * nothing is held. The change is a project rule, so Settings shows it and can undo it, and it
 * lands in the Activity feed as the person's.
 *
 * The write runs on the computer side and is wired in by the composition layer
 * ({@link setProjectCreditsWriter}), so this front-door module never imports runtime code.
 *
 * @module services/core/runtime-doors/account-rules/project-credits-capability
 */
import type { PersonBarCopy } from '@dorkos/shared/capabilities';
import {
  AccountEligibilityResponseSchema,
  ProjectWithoutCreditsRequestSchema,
  type AccountEligibilityResponse,
} from '@dorkos/shared/project-schemas';

import { CapabilityToolError, defineCapability } from '../../capabilities/capability-definition.js';
import { RUNTIME_READ_SENTENCES as SAYS } from '../runtime-read-refusals.js';

/** What the person bar says when anything but a person tries to change an account rule. */
export const ACCOUNT_RULES_BAR: PersonBarCopy = {
  code: 'person_only',
  subject: 'where each Claude account may be used',
  agent:
    'DorkOS changed nothing. Which projects a Claude account may work in is a decision ' +
    'only a person makes. Ask them to change it in Settings → Runtimes.',
};

/** What one keep-credits-out write came to, as the computer side reports it. */
export type KeepCreditsOutcome =
  | { readonly kind: 'kept'; readonly answer: AccountEligibilityResponse }
  /** The server knows no folder for that chat. */
  | { readonly kind: 'no-chat' }
  /** The chat's folder (or its repository) is outside the folders DorkOS may open. */
  | { readonly kind: 'outside' }
  /** The chat's folder is in no project, so there is nothing to keep credits out of. */
  | { readonly kind: 'no-project' };

/** The write, as the running server does it. A failure throws. */
export type ProjectCreditsWriter = (sessionId: string) => Promise<KeepCreditsOutcome>;

/** Set by the running server; absent, the write says the runtimes are still starting. */
let writer: ProjectCreditsWriter | undefined;

/**
 * Teach the write where to write.
 *
 * @param next - The writer; `undefined` leaves it answering that it is not ready.
 */
export function setProjectCreditsWriter(next: ProjectCreditsWriter | undefined): void {
  writer = next;
}

/**
 * Refuse with one of the fixed sentences (`runtime-read-refusals.ts`).
 *
 * @param code - The tool code.
 * @param error - Its sentence.
 */
function refuse(code: string, error: string): never {
  throw new CapabilityToolError({ code, error });
}

/** `runtimes.keep_credits_out_of_project`: keep DorkOS credits out of a chat's project. */
export const keepCreditsOutOfProjectCapability = defineCapability({
  id: 'runtimes.keep_credits_out_of_project',
  title: 'Keep DorkOS credits out of a chat’s project',
  description:
    'Lets the project a chat works in use only the Claude accounts it may use today, never ' +
    'DorkOS credits. Answers every account as the project sees it, and what a new chat there ' +
    'would run on. Only a person.',
  tier: 'act',
  area: null,
  areaNote: 'a person’s own account rules in Settings → Runtimes; agents are refused',
  input: ProjectWithoutCreditsRequestSchema,
  output: AccountEligibilityResponseSchema,
  httpErrors: {
    404: { description: '`session_not_found`: DorkOS knows no folder for that chat.' },
    409: { description: '`conflict`: the chat’s folder is in no project.' },
    500: { description: '`internal_error`: the change could not be saved.' },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/runtimes/claude-code/project-accounts/without-credits',
      audience: 'person',
      callerBar: 'person',
      personCopy: ACCOUNT_RULES_BAR,
      inputRefusal: { detail: 'Send the chat as `sessionId`.', issues: true },
    },
  },
  invoke: async (deps, { sessionId }) => {
    if (!writer) refuse('RUNTIMES_UNAVAILABLE', SAYS.notReady);
    let outcome: KeepCreditsOutcome;
    try {
      outcome = await writer(sessionId);
    } catch (err) {
      // Logged as the hand route logged it; the answer is the fixed sentence.
      deps.logger.error('[Runtimes] could not keep credits out of a project', {
        err: String(err),
      });
      refuse('PROJECT_CREDITS_FAILED', SAYS.projectCreditsFailed);
    }
    if (outcome.kind === 'no-chat') refuse('PROJECT_CREDITS_NO_CHAT', SAYS.projectCreditsNoChat);
    if (outcome.kind === 'outside') refuse('OUTSIDE_FOLDER', SAYS.outsideFolder);
    if (outcome.kind === 'no-project') {
      refuse('PROJECT_CREDITS_NO_PROJECT', SAYS.projectCreditsNoProject);
    }
    return outcome.answer;
  },
});
