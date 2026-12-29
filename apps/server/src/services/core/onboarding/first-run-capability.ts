/**
 * The Welcome screen's pick as the capability the mount serves on `POST /api/onboarding/first-run`
 * (spec `one-minute-onboarding` §4.1, DOR-4978): the same answers and refusals the hand route had.
 *
 * It saves keys and moves the default runtime, so it asks two things before it reads its input, on
 * the REST path and on `/invoke` alike: first where the caller is (`http.accountOwnerPlace`: at this
 * computer, or on an encrypted connection, else `403 operator_only`), then who (`http.callerBar:
 * 'account-owner'`, `403 person_only` or `403 owner_only`). Below the mount a call has no pass and
 * is refused `person_only`. There is no MCP tool.
 *
 * The body may carry an API key. It goes to the key store and to the service it belongs to, and
 * nowhere else: a body that does not check out is answered with one fixed sentence, and a failure is
 * logged by its class alone.
 *
 * @module services/core/onboarding/first-run-capability
 */
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';
import {
  FirstRunRequestSchema,
  FirstRunResultSchema,
  type FirstRunRefusalCode,
} from '@dorkos/shared/onboarding-schemas';
import { z } from 'zod';

import { logUnexpectedFailure } from '../../../lib/http/unexpected-failure.js';
import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
} from '../capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../capabilities/declarations/refusal-sentences.js';
import { FirstRunError, applyFirstRun, type FirstRunDeps } from './first-run.js';

/** What both of the bar's refusals say, as the hand route said them; the welcome says it too. */
export const OWNER_ONLY_SETUP: AccountOwnerCopy = {
  personOnly: 'Only the owner can set up DorkOS.',
  ownerOnly: 'Only the owner can set up DorkOS.',
};

/**
 * The request body as documented. The handler parses `FirstRunRequestSchema`, whose custom setup
 * refuses a key reference with `z.never()`, which OpenAPI cannot express; this flattens the same
 * union for the reference page.
 */
const FirstRunRequestDocSchema = z.object({
  path: z.enum(['dorkos', 'own', 'none']),
  choice: z
    .object({
      kind: z.enum(['openai', 'anthropic', 'openrouter', 'local', 'custom', 'agent-app']),
      apiKey: z.string().optional(),
      inference: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('For `custom`: source, provider, protocol, endpoint, model and limits'),
    })
    .optional()
    .describe('For `own`: what was picked in the Own AI list'),
});

const refusals = ownRefusals({
  FIRST_RUN_UNREADABLE: {
    status: 400,
    code: 'invalid_request',
    detail: 'Choose how your agents run.',
    when: 'the body is not one of the known picks',
  },
  FIRST_RUN_FAILED: {
    status: 500,
    code: 'internal_error',
    detail: 'Couldn’t finish setup. Try again.',
    when: 'something else went wrong',
  },
});

/** The tool code of every refusal the first run's own service words. */
const FIRST_RUN_REFUSED = 'FIRST_RUN_REFUSED';

/** How each of those is answered. */
const FIRST_RUN_PROBLEM = {
  onboarding_complete: { status: 409, code: 'already_resolved' },
  invalid_key: { status: 400, code: 'invalid_request' },
  invalid_setup: { status: 400, code: 'invalid_request' },
  models_unreachable: { status: 502, code: 'upstream_unavailable' },
} as const satisfies Record<FirstRunRefusalCode, Pick<RebuiltRefusal, 'status' | 'code'>>;

/** One of the service's own refusals, as the handler throws it. */
const RefusedSchema = z.object({
  reason: z.enum(['onboarding_complete', 'invalid_key', 'invalid_setup', 'models_unreachable']),
  /** Written in `first-run.ts` or `doe-credentials.ts`: never a service's own text, never a key. */
  sentence: z.string().min(1),
});

/** Read one back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusedSchema.safeParse(payload);
  return read.success
    ? { ...FIRST_RUN_PROBLEM[read.data.reason], detail: read.data.sentence }
    : undefined;
}

/** The running server's writers for one call, installed by `routes/onboarding.ts`. */
let wired: (() => FirstRunDeps) | undefined;

/**
 * Install the running server's writers for a pick, or clear them.
 *
 * @param next - The config and the writers for one call; `undefined` clears them.
 */
export function setFirstRunDeps(next: (() => FirstRunDeps) | undefined): void {
  wired = next;
}

/** The installed writers for this call. */
function firstRunDeps(): FirstRunDeps {
  if (!wired) throw new Error('The app has not installed the first run’s writers yet.');
  return wired();
}

/** `onboarding.apply_first_run`: record the path picked on the Welcome screen, and set it up. */
export const applyFirstRunCapability = defineCapability({
  id: 'onboarding.apply_first_run',
  title: 'Record and set up the path picked on the Welcome screen',
  description:
    'Calls run one at a time. Checks the key and reads the service model list with it first, ' +
    'and writes nothing when the key is refused (by DorkOS, or a 401 or 403 from the ' +
    'service). Any other failed read keeps the key and starts on the service usual model ' +
    '(`modelListed: false`). Then undoes what an earlier pick set up (a ' +
    'credits record goes back to the own sign-in, the default runtime and DorkBot go back to ' +
    'what they were) and applies this one: DorkOS moves the default runtime and DorkBot to ' +
    'DorkOS, clears the model setup so DorkOS picks the model, and leaves credits to the new ' +
    'link; Own AI saves the key (or finds the local model) with the model DorkOS picked from ' +
    "the service's list and turns credits off for DorkOS; no account records the path only. " +
    'This computer and its owner only.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own first-run choice; agents never make it',
  input: z.object({
    // As sent: read through `FirstRunRequestSchema` in the handler.
    pick: z.unknown().optional(),
  }),
  httpBody: FirstRunRequestDocSchema,
  output: FirstRunResultSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/onboarding/first-run',
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: OWNER_ONLY_SETUP,
      accountOwnerPlace: 'Setup is only available on this computer.',
      bodyField: 'pick',
    },
  },
  httpErrors: {
    ...refusals.httpErrors,
    400: {
      ...refusals.httpErrors[400]!,
      description: '`invalid_request`: not a known path, or the key or setup was refused',
      rebuilds: { [FIRST_RUN_REFUSED]: rebuilt },
    },
    409: { description: '`already_resolved`: the first run is finished or dismissed' },
    502: {
      description:
        '`upstream_unavailable`: a model on this computer did not answer; nothing was saved',
    },
  },
  invoke: async (_deps, input) => {
    const pick = FirstRunRequestSchema.safeParse(input.pick);
    if (!pick.success) throw refusals.refuse('FIRST_RUN_UNREADABLE');
    try {
      return await applyFirstRun(pick.data, firstRunDeps());
    } catch (error) {
      if (error instanceof FirstRunError) {
        throw new CapabilityToolError({
          code: FIRST_RUN_REFUSED,
          error: error.message,
          reason: error.code,
          sentence: error.message,
        });
      }
      logUnexpectedFailure('onboarding.apply_first_run', error);
      throw refusals.refuse('FIRST_RUN_FAILED');
    }
  },
});
