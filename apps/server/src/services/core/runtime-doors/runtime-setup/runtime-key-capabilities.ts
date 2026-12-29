/**
 * Saving and trying a runtime's own key, as capabilities the mount serves on the paths the app
 * always used (ADR 261123-170830, DOR-4978):
 *
 * | Capability                    | Path                                                       |
 * | ----------------------------- | ---------------------------------------------------------- |
 * | `runtimes.save_doe_key`       | `POST /api/runtimes/doe/credential`                        |
 * | `runtimes.save_key`           | `POST /api/runtimes/{type}/credential`                     |
 * | `runtimes.save_openrouter_key` | `POST /api/runtimes/opencode/openrouter/key`              |
 * | `runtimes.save_provider_key`  | `POST /api/runtimes/opencode/provider/credential`          |
 * | `runtimes.check_key`          | `POST /api/runtimes/{type}/credential/checks`              |
 * | `runtimes.check_provider_key` | `POST /api/runtimes/opencode/provider/credential/checks`   |
 *
 * **Saving** is the person's alone, at this computer: the `front-door` bar, with the subject its
 * hand route named. A key chooses whose account every prompt is sent on, and a provider's address
 * where, so a save waits for the owner to confirm it's them (`http.stepUp`, `credential`) and the
 * sheet names the address. The DorkOS model's key does not wait. **Trying** a key saves nothing
 * and never waits: anyone at this computer may (the `place` bar), an API key only at Full
 * autonomy. A saved key is only ever sent to the address it was saved for. None has an MCP tool.
 *
 * **The key itself** goes to the service that stores or tries it and nowhere else: not into the
 * held statement, a log line, the audit log or an answer, and the mount drops it from the request
 * once the input is read (`http.secretBody`). What a service said no with is its own sentence,
 * which holds no key; it is answered and never logged.
 *
 * @module services/core/runtime-doors/runtime-setup/runtime-key-capabilities
 */
import { z } from 'zod';
import type {
  FrontDoorSubject,
  HttpSurface,
  InputRefusalSentence,
} from '@dorkos/shared/capabilities';
import { DoeCredentialRequestSchema } from '@dorkos/shared/runtime-connect-schemas';

import { logger } from '../../../../lib/logger.js';
import {
  CapabilityToolError,
  defineCapability,
  ownRefusals,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../../capabilities/declarations/refusal-sentences.js';
import { runtimeSetup, type RuntimeKeyOutcome } from './runtime-setup-port.js';

/** Why the saves sit in no permission area, for the catalog. */
const SAVE_NOTE = 'a person’s own runtime keys; agents are refused';

/** Why trying a key sits in no permission area. */
const CHECK_NOTE = 'tries a key against its own service and saves nothing';

/** The tool code a service's own refusal is thrown with; its `said` never reaches the log. */
const REFUSED = 'RUNTIME_KEY_REFUSED';

const RefusedSchema = z.object({
  status: z.union([z.literal(400), z.literal(409), z.literal(500), z.literal(502)]),
  said: z.string().min(1),
});

/** Read a service's refusal back for the mount (`httpErrors.rebuilds`), status and sentence kept. */
function refusedByService(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusedSchema.safeParse(payload);
  if (!read.success) return undefined;
  const { status, said } = read.data;
  return { status, code: status >= 500 ? 'internal_error' : 'invalid_request', detail: said };
}

/** What a service that would not take a key answers, on every door here. */
const SERVICE_REFUSED = {
  400: {
    description: '`invalid_request`: the body fails its checks, or the key can’t be used, and why.',
    rebuilds: { [REFUSED]: refusedByService },
  },
} as const;

/** Codex applies its key itself, and answers `502` when that fails. */
const CODEX_REFUSED = {
  502: { description: '`internal_error`: Codex did not take the key, and why.' },
} as const;

/**
 * Run one key's save or check: the service's own refusal keeps its status and sentence, and
 * anything unexpected is the door's one fixed sentence. Neither the error nor the key is logged.
 *
 * @param work - The save or the check.
 * @param broke - Say what the door says for a failure nobody expected, and log what it may.
 */
async function keyWork<T>(
  work: () => Promise<RuntimeKeyOutcome<T>>,
  broke: () => CapabilityToolError
): Promise<T> {
  let outcome: RuntimeKeyOutcome<T>;
  try {
    outcome = await work();
  } catch {
    throw broke();
  }
  if (outcome.kind === 'refused') {
    const { status, said } = outcome;
    throw new CapabilityToolError({
      code: REFUSED,
      error: 'The key was not accepted.',
      status,
      said,
    });
  }
  return outcome.result;
}

/** A save's door: the person at this computer, for the subject its hand route named. */
const saveDoor = (path: string, subject: FrontDoorSubject, detail: InputRefusalSentence) =>
  ({
    method: 'post',
    path,
    audience: 'person',
    callerBar: 'front-door',
    frontDoorSubject: subject,
    secretBody: true,
    inputRefusal: { detail, issues: true },
  }) as const satisfies HttpSurface;

/** A save that also waits for the owner to confirm it's them. */
const heldSaveDoor = (path: string, detail: InputRefusalSentence) =>
  ({
    ...saveDoor(path, "a runtime's sign-in", detail),
    stepUp: { kind: 'credential', subject: "a runtime's sign-in" },
  }) as const satisfies HttpSurface;

/** A check's door: anyone at this computer, an API key only at Full autonomy. */
const checkDoor = (path: string, detail: InputRefusalSentence) =>
  ({
    method: 'post',
    path,
    callerBar: 'place',
    placeSentence: 'Runtime connect actions are only available on this computer.',
    secretBody: true,
    inputRefusal: { detail, issues: true },
  }) as const satisfies HttpSurface;

const Key = z.string().min(1);

/** Named apart from the path's segment, so a `type` in the body never picks the runtime. */
const RUNTIME_PARAM = { params: { type: 'runtime' } } as const;

const doeRefusals = ownRefusals({
  DOE_KEY_NOT_SAVED: {
    status: 500,
    code: 'internal_error',
    detail: 'Could not save the API key.',
    when: 'the key or the settings could not be saved',
  },
});

/** `runtimes.save_doe_key`: save the DorkOS model's key and settings. */
const saveDoeKeyCapability = defineCapability({
  id: 'runtimes.save_doe_key',
  title: 'Save the DorkOS model’s API key and settings',
  description:
    'The owner at this computer only. Saves the key, bound to the endpoint in `inference`, and ' +
    'the settings with it. The answer never carries the key. An Anthropic subscription token is ' +
    'refused: it cannot run DorkOS agents.',
  tier: 'act',
  area: null,
  areaNote: SAVE_NOTE,
  input: DoeCredentialRequestSchema,
  output: z.object({ ok: z.literal(true), hasKey: z.literal(true) }),
  surfaces: {
    http: saveDoor(
      '/api/runtimes/doe/credential',
      'model settings',
      'Enter an API key and model settings.'
    ),
  },
  httpErrors: {
    ...SERVICE_REFUSED,
    409: { description: '`invalid_request`: that account name is already in use.' },
    ...doeRefusals.httpErrors,
  },
  invoke: async (_deps, { inference, secret, profileId }) => {
    const setup = runtimeSetup();
    await keyWork(
      () => setup.saveDoeKey(inference, secret, profileId),
      () => doeRefusals.refuse('DOE_KEY_NOT_SAVED')
    );
    return { ok: true as const, hasKey: true as const };
  },
});

const saveRefusals = ownRefusals({
  RUNTIME_KEY_NOT_SAVED: {
    status: 500,
    code: 'internal_error',
    detail: 'Could not save the API key.',
    when: 'the key could not be saved',
  },
});

/** `runtimes.save_key`: save the key one runtime runs on. */
const saveKeyCapability = defineCapability({
  id: 'runtimes.save_key',
  title: 'Save a runtime’s own API key',
  description:
    'The person at this computer only. Tries the key against the service that issues it, then ' +
    'saves it encrypted (Codex keeps its own, so its `ref` is null). The answer never carries ' +
    'the key. Waits for the owner to confirm it’s them (`428`).',
  tier: 'act',
  area: null,
  areaNote: SAVE_NOTE,
  input: z.object({
    runtime: z.string().describe('The runtime: `claude-code` or `codex`.'),
    secret: Key.describe('The API key.'),
  }),
  output: z.object({
    ref: z.string().nullable().describe('Where the key is kept, never the key.'),
  }),
  surfaces: {
    http: {
      ...heldSaveDoor('/api/runtimes/{type}/credential', 'An API key is required.'),
      ...RUNTIME_PARAM,
    },
  },
  httpErrors: { ...SERVICE_REFUSED, ...saveRefusals.httpErrors, ...CODEX_REFUSED },
  stepUpHold: {
    statement: (_deps, { runtime }) => ({
      target: `runtime:${runtime}`,
      input: { op: 'runtime-credential', type: runtime },
      reason: `Run ${runtime} on the key you typed.`,
    }),
  },
  invoke: (_deps, { runtime, secret }) => {
    const setup = runtimeSetup();
    return keyWork(
      () => setup.saveKey(runtime, secret),
      () => {
        logger.error('[Runtimes] Credential store failed unexpectedly', { type: runtime });
        return saveRefusals.refuse('RUNTIME_KEY_NOT_SAVED');
      }
    );
  },
});

const openRouterRefusals = ownRefusals({
  OPENROUTER_KEY_NOT_SAVED: {
    status: 500,
    code: 'internal_error',
    detail: 'Could not save the OpenRouter key.',
    when: 'the key could not be saved',
  },
});

/** `runtimes.save_openrouter_key`: send OpenCode's prompts through OpenRouter. */
const saveOpenRouterKeyCapability = defineCapability({
  id: 'runtimes.save_openrouter_key',
  title: 'Save an OpenRouter key for OpenCode',
  description:
    'The person at this computer only. Tries the key with OpenRouter, saves it and makes ' +
    'OpenRouter OpenCode’s service. A key OpenRouter does not take answers `200` with `ok: ' +
    'false` and why. Waits for the owner to confirm it’s them (`428`).',
  tier: 'act',
  area: null,
  areaNote: SAVE_NOTE,
  input: z.object({ key: Key.describe('The OpenRouter key.') }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().optional().describe('Why the key was not saved. Never the key.'),
  }),
  surfaces: {
    http: heldSaveDoor('/api/runtimes/opencode/openrouter/key', 'An OpenRouter key is required.'),
  },
  httpErrors: openRouterRefusals.httpErrors,
  stepUpHold: {
    statement: () => ({
      target: 'opencode-provider:openrouter',
      input: { op: 'openrouter-key' },
      reason: "Send OpenCode's prompts to OpenRouter, with the key you typed.",
    }),
  },
  invoke: async (_deps, { key }) => {
    const setup = runtimeSetup();
    try {
      return await setup.saveOpenRouterKey(key);
    } catch {
      logger.error('[Runtimes] OpenRouter key store failed unexpectedly');
      throw openRouterRefusals.refuse('OPENROUTER_KEY_NOT_SAVED');
    }
  },
});

const providerRefusals = ownRefusals({
  PROVIDER_KEY_NOT_SAVED: {
    status: 500,
    code: 'internal_error',
    detail: 'Could not save the key. Try again.',
    when: 'the key could not be saved',
  },
});

/** `runtimes.save_provider_key`: choose where OpenCode's prompts go, and the key for it. */
const saveProviderKeyCapability = defineCapability({
  id: 'runtimes.save_provider_key',
  title: 'Save the key for OpenCode’s own service',
  description:
    'The person at this computer only. Tries the key, saves it and makes this service ' +
    'OpenCode’s. An empty `secret` keeps the saved key and changes only the address. Waits for ' +
    'the owner to confirm it’s them (`428`), and the sheet names the address.',
  tier: 'act',
  area: null,
  areaNote: SAVE_NOTE,
  input: z.object({
    providerId: z.string().min(1).describe('The service, by its id.'),
    // An EMPTY string is a real request: keep the key already saved, only the address changed.
    secret: z.string().describe('The key, or empty to keep the saved one.'),
    baseURL: z.string().nullable().optional().describe('The service’s address, when it has one.'),
  }),
  output: z.object({
    ref: z.string().nullable().describe('Where the key is kept, never the key.'),
  }),
  surfaces: {
    http: heldSaveDoor(
      '/api/runtimes/opencode/provider/credential',
      'Send the service name and its API key.'
    ),
  },
  httpErrors: { ...SERVICE_REFUSED, ...providerRefusals.httpErrors },
  stepUpHold: {
    statement: (_deps, { providerId, baseURL }) => ({
      target: `opencode-provider:${providerId}`,
      input: { op: 'provider-credential', providerId, baseURL: baseURL ?? null },
      reason: baseURL
        ? `Send OpenCode's prompts to ${providerId} at ${baseURL}, with the key you typed.`
        : `Send OpenCode's prompts to ${providerId}, with the key you typed.`,
    }),
  },
  invoke: (_deps, { providerId, secret, baseURL }) => {
    const setup = runtimeSetup();
    return keyWork(
      () => setup.saveProviderKey({ providerId, secret, baseURL: baseURL ?? null }),
      () => {
        logger.error('[Runtimes] Provider credential store failed unexpectedly');
        return providerRefusals.refuse('PROVIDER_KEY_NOT_SAVED');
      }
    );
  },
});

/** How a key did against its own service: a key that is not accepted is still a `200`. */
const KeyCheckSchema = z
  .discriminatedUnion('ok', [
    z.object({ ok: z.literal(true) }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(['rejected', 'unreachable', 'unexpected']),
      message: z.string().describe('One line a person can act on. It never holds the key.'),
    }),
  ])
  .openapi('CredentialCheckResult');

const checkRefusals = ownRefusals({
  RUNTIME_KEY_NOT_CHECKED: {
    status: 500,
    code: 'internal_error',
    detail: 'Could not check the API key.',
    when: 'the key could not be tried',
  },
});

/** `runtimes.check_key`: try one runtime's key, saving nothing. */
const checkKeyCapability = defineCapability({
  id: 'runtimes.check_key',
  title: 'Try a runtime’s own key',
  description:
    'Only at this computer, and an API key needs Full autonomy. Tries Claude Code’s key against ' +
    'Anthropic, or Codex’s against OpenAI, and saves nothing. Leave `secret` out to try the saved key; only Claude Code has ' +
    'one DorkOS can try. A key that is not accepted is a `200` with `ok: false`.',
  tier: 'act',
  area: null,
  areaNote: CHECK_NOTE,
  input: z.object({
    runtime: z.string().describe('The runtime: `claude-code` or `codex`.'),
    secret: Key.optional().describe('The key to try. Absent, the saved one.'),
  }),
  output: KeyCheckSchema,
  surfaces: {
    http: {
      ...checkDoor('/api/runtimes/{type}/credential/checks', 'An API key must be a string.'),
      ...RUNTIME_PARAM,
    },
  },
  httpErrors: { ...SERVICE_REFUSED, ...checkRefusals.httpErrors },
  invoke: (_deps, { runtime, secret }) => {
    const setup = runtimeSetup();
    return keyWork(
      () => setup.checkKey(runtime, secret ?? null),
      () => {
        logger.error('[Runtimes] Credential check failed unexpectedly', { type: runtime });
        return checkRefusals.refuse('RUNTIME_KEY_NOT_CHECKED');
      }
    );
  },
});

const providerCheckRefusals = ownRefusals({
  PROVIDER_KEY_NOT_CHECKED: {
    status: 500,
    code: 'internal_error',
    detail: 'Could not check the key.',
    when: 'the key could not be tried',
  },
});

/** `runtimes.check_provider_key`: try a key against OpenCode's service, saving nothing. */
const checkProviderKeyCapability = defineCapability({
  id: 'runtimes.check_provider_key',
  title: 'Try a key for OpenCode’s service',
  description:
    'Only at this computer, and an API key needs Full autonomy. Tries the key against the ' +
    'service it is for, the same check a save runs, and saves nothing. Leave `secret` out to try the saved key, which is only ever sent ' +
    'to the address it was saved for. A key that is not accepted is a `200` with `ok: false`.',
  tier: 'act',
  area: null,
  areaNote: CHECK_NOTE,
  input: z.object({
    providerId: z.string().min(1).describe('The service, by its id.'),
    secret: Key.optional().describe('The key to try. Absent, the saved one.'),
    baseURL: z.string().nullable().optional().describe('The service’s address, when it has one.'),
  }),
  output: KeyCheckSchema,
  surfaces: {
    http: checkDoor(
      '/api/runtimes/opencode/provider/credential/checks',
      'Name the service the key is for.'
    ),
  },
  httpErrors: { ...SERVICE_REFUSED, ...providerCheckRefusals.httpErrors },
  invoke: (_deps, { providerId, secret, baseURL }) => {
    const setup = runtimeSetup();
    return keyWork(
      () =>
        setup.checkProviderKey({ providerId, secret: secret ?? null, baseURL: baseURL ?? null }),
      () => {
        logger.error('[Runtimes] Provider key check failed unexpectedly');
        return providerCheckRefusals.refuse('PROVIDER_KEY_NOT_CHECKED');
      }
    );
  },
});

/** The runtime key doors; on every server, in the runtime reads' domain. */
export const runtimeKeyCapabilities: readonly CapabilityDefinition[] = [
  saveDoeKeyCapability,
  saveKeyCapability,
  saveOpenRouterKeyCapability,
  saveProviderKeyCapability,
  checkKeyCapability,
  checkProviderKeyCapability,
];
