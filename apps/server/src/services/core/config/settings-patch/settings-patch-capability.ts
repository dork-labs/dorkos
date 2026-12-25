/**
 * The settings write the DorkOS app saves through, as the capability the mount serves on
 * `PATCH /api/config` (DOR-4978, ADR 261123-170830): `config.update`, with the body,
 * answers, refusals and "Confirm it's you" hold the hand route had.
 *
 * Its own id, not `operator.config_patch`: that is the agents' MCP tool, which asks on a card,
 * and an `http.stepUp` hold has no MCP surface. Both write through `applyGuardedConfigWrite`.
 *
 * **Who may write what is decided per setting**, as on the hand route: any caller the session
 * gate let in may save an ordinary preference (`area: null`), and the bars for an `operator-only`
 * setting come from the real request (the `configWrite` request fact,
 * `routes/config-write-authority.ts`), on the ask and again on the confirm. The hold's `when`
 * runs the hand route's checks in its order (`checkSettingsPatch`, `routes/config-patch-http.ts`):
 * a Files & commands raise from the network, the settings only their own routes write, those
 * bars, then the merged settings check. Only a patch naming an Owner-only front-door setting is
 * held, its subject the stake of the first one. Below the mount (no request) the hold refuses
 * every call (`CONFIG_PATCH_NEEDS_REQUEST`), so it never runs. In a marked turn an agent's call
 * asks first, as `config_patch` does (`marked-turn-holds.ts`).
 *
 * **Its refusals are the hand route's own**, sentences the server built (the settings a bar
 * refused, the first field a settings check failed on): the handler throws
 * `CONFIG_PATCH_REFUSED` with the problem, and its `httpErrors` reader sends it through its own
 * schema (`declarations/refusal-sentences.ts`).
 *
 * @module services/core/config/settings-patch/settings-patch-capability
 */
import { z } from 'zod';
import type { StepUpSubject } from '@dorkos/shared/capabilities';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
  type CapabilityDeps,
} from '../../capabilities/capability-definition.js';
import type { CapabilityRequestFacts } from '../../capabilities/context/request-facts.js';
import type { RebuiltRefusal } from '../../capabilities/declarations/refusal-sentences.js';
import type { ConfigWriteAuthority } from '../../operator/config-write.js';

/** The tool code every refusal of the settings write throws. */
export const CONFIG_PATCH_REFUSED = 'CONFIG_PATCH_REFUSED';

/** The problem codes a settings write's refusal may carry, as the hand route mapped them. */
const SETTINGS_PROBLEM_CODES = [
  'invalid_request',
  'person_only',
  'owner_only',
  'operator_only',
  'forbidden',
  'not_from_network',
  'internal_error',
] as const;

/** One refusal of the settings write, as the hand route sent it. */
export type SettingsPatchProblem = RebuiltRefusal & {
  readonly code: (typeof SETTINGS_PROBLEM_CODES)[number];
};

/** What the checks before the write decided for one patch. */
export type SettingsPatchCheck =
  | { readonly held: false }
  /** It waits for "Confirm it's you", the front-door bar naming this. */
  | { readonly held: true; readonly subject: StepUpSubject }
  | { readonly refused: SettingsPatchProblem };

/** What one settings write answered. */
export type SettingsPatchOutcome =
  | { readonly ok: true; readonly body: SettingsPatchAnswer }
  | { readonly ok: false; readonly problem: SettingsPatchProblem };

/** What a saved patch answers: the curated settings, and any warnings. */
const SettingsPatchAnswerSchema = z.object({
  success: z.literal(true),
  config: z.record(z.string(), z.unknown()).describe('The saved settings, secrets withheld.'),
  warnings: z.array(z.string()).optional(),
});

/** A saved patch's answer. */
export type SettingsPatchAnswer = z.infer<typeof SettingsPatchAnswerSchema>;

/** What the settings write checks and writes with, handed in by boot (`configDoorDeps`, `routes/config.ts`). */
export interface SettingsPatchDeps {
  /**
   * The hand route's checks before its write, in its order, on the request that runs it
   * (`routes/config-patch-http.ts`).
   */
  readonly check: (patch: unknown, request: CapabilityRequestFacts) => SettingsPatchCheck;
  /** The write, its side effects and its answer, or its refusal. */
  readonly write: (
    patch: unknown,
    authority: ConfigWriteAuthority
  ) => Promise<SettingsPatchOutcome>;
}

/** The deps, beside the default agent's (`defaultAgentDeps.settingsPatch`), or a refusal. */
function settingsPatchDepsOf(deps: CapabilityDeps): SettingsPatchDeps {
  const settingsPatch = deps.defaultAgentDeps?.settingsPatch;
  if (settingsPatch) return settingsPatch;
  throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
}

/** Refuse with the hand route's own problem. */
function refused(problem: SettingsPatchProblem): CapabilityToolError {
  return new CapabilityToolError({ code: CONFIG_PATCH_REFUSED, error: problem.detail, problem });
}

/** The request facts the mount worked out; absent below the mount, which refuses. */
function requestOf(request: CapabilityRequestFacts | undefined): CapabilityRequestFacts {
  if (request?.configWrite) return request;
  throw new CapabilityToolError({
    code: 'CONFIG_PATCH_NEEDS_REQUEST',
    error: 'Settings are saved through the settings route.',
  });
}

/** The checks for one call: whether it is held, and its subject; a refusal throws. */
function checked(
  deps: CapabilityDeps,
  patch: unknown,
  request: CapabilityRequestFacts | undefined
): Exclude<SettingsPatchCheck, { refused: SettingsPatchProblem }> {
  const outcome = settingsPatchDepsOf(deps).check(patch, requestOf(request));
  if ('refused' in outcome) throw refused(outcome.refused);
  return outcome;
}

/** The refusal's problem, as the mount may send it: nothing its schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.union([z.literal(400), z.literal(403), z.literal(409), z.literal(500)]),
    code: z.enum(SETTINGS_PROBLEM_CODES),
    detail: z.string().min(1).max(1000),
    extensions: z
      .object({ paths: z.array(z.string().max(200)).max(200), message: z.string().max(2000) })
      .strict()
      .optional(),
  }),
});

/** Read a settings refusal back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusalSchema.safeParse(payload);
  return read.success ? read.data.problem : undefined;
}

/**
 * The subjects a held patch may name besides the fallback: each front-door stake's
 * (`FRONT_DOOR_STAKES`). The mount refuses a statement naming one off this list
 * (`routes/capability-step-up.ts`), and the settings tests pin each stake's.
 */
const SUBJECTS = [
  'who can reach DorkOS',
  'the accounts and keys DorkOS uses',
  'which code DorkOS runs',
] as const satisfies readonly StepUpSubject[];

/** `config.update`: save a settings patch, as Settings saves it. */
export const patchSettingsCapability: CapabilityDefinition = defineCapability({
  id: 'config.update',
  title: 'Save settings',
  description:
    'Deep-merges a partial settings object into the saved settings and answers with them, ' +
    'secrets withheld. Arrays replace. An agent may save ordinary preferences; a setting only ' +
    'a person may change is refused for anyone else (`403`), and one that decides who reaches ' +
    'DorkOS, its accounts and keys, or the code it runs waits for the owner to confirm it’s ' +
    'them (`428`). Permissions and remote access have their own routes (`400`).',
  tier: 'act',
  area: null,
  areaNote: 'the settings route’s own bars decide per setting; agents are refused a person’s',
  network: 'handler-rules',
  // Any object: the merged settings check, not this schema, judges each field, in its own words.
  input: z
    .object({})
    .catchall(z.unknown())
    .describe('A partial settings object, e.g. { "ui": { "theme": "dark" } }.'),
  output: SettingsPatchAnswerSchema,
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/config',
      requestFacts: ['configWrite'],
      // A body that is not an object, in the settings write's own words.
      inputRefusal: { detail: 'Request body must be a JSON object' },
      stepUp: { kind: 'setting', subject: 'how DorkOS is set up', subjects: SUBJECTS },
    },
  },
  httpErrors: {
    400: { description: '`invalid_request`: a setting failed its check, or has its own route.' },
    403: {
      description:
        '`person_only`, `owner_only`, `operator_only`: a setting this caller may not change, ' +
        'with `paths` and `message`; `not_from_network`: a raise of a Files & commands stop.',
      rebuilds: { [CONFIG_PATCH_REFUSED]: rebuilt },
    },
    409: { description: '`forbidden`: a setting moved since it was asked for.' },
    500: { description: '`internal_error`: the settings weren’t saved.' },
  },
  stepUpHold: {
    action: 'config.front-door',
    readsRequest: true,
    when: (input, deps, call) => checked(deps, input, call.request).held,
    statement: (deps, input, call) => {
      const outcome = checked(deps, input, call.request);
      return {
        target: 'settings',
        input,
        reason: 'Save these DorkOS access settings.',
        ...(outcome.held ? { subject: outcome.subject } : {}),
      };
    },
  },
  invoke: async (deps, input, context) => {
    const { configWrite } = requestOf(context.request);
    const outcome = await settingsPatchDepsOf(deps).write(input, configWrite!);
    if (!outcome.ok) throw refused(outcome.problem);
    return outcome.body;
  },
});
