/**
 * The runtime connect routes still served by hand (`routes/runtimes.ts`,
 * `routes/runtimes-doe-setup.ts`): the DorkOS model setup writes and credits
 * models, local Ollama detection and its model list, and trying a key before
 * it is saved. These entries describe what the routes answer today; they
 * validate nothing. The Ollama and key-check answers are interfaces in
 * `@dorkos/shared/runtime-connect`, mirrored here by hand.
 *
 * @module services/core/openapi/runtimes-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { DoeInferenceConfigSchema } from '@dorkos/shared/config-schema';
import { ModelTierSchema } from '@dorkos/shared/schemas';
import {
  DoeCreditsCatalogSchema,
  DoeInferenceMetadataSchema,
  DoeProtocolSchema,
} from '@dorkos/shared/runtime-connect-schemas';
import { INTERNAL_ERROR_RESPONSE, problemResponse } from './problem-openapi.js';

const TAGS = ['Runtimes'];

/** Every route here answers only a caller at this computer. */
const AT_THIS_COMPUTER = 'Only at this computer. ';

/** Mirrors `OllamaCatalogModel`. */
const OllamaCatalogModelSchema = z.object({
  id: z.string().describe('The Ollama tag to pull, such as `qwen2.5-coder:7b`.'),
  label: z.string(),
  paramsB: z.number().describe('About how many billion parameters.'),
  downloadBytes: z.number(),
  sizeLabel: z.string(),
  minMemoryBytes: z.number().describe('About how much memory it needs to run.'),
  note: z.string(),
  tier: ModelTierSchema.optional(),
});

/** Mirrors `OllamaModelAssessment`: an estimate, never a benchmark. */
const OllamaModelAssessmentSchema = z
  .object({
    model: OllamaCatalogModelSchema,
    verdict: z.enum(['runs-well', 'may-be-slow', 'too-large']),
    explanation: z.string(),
  })
  .openapi('OllamaModelAssessment');

/** Mirrors `OllamaStatus`, as the detection route answers it. */
const OllamaStatusSchema = z.object({
  running: z.boolean().describe('Whether Ollama answered the short check.'),
  models: z.array(z.object({ name: z.string(), size: z.number().optional() })),
  installed: z.array(
    z.object({ id: z.string(), sizeBytes: z.number(), assessment: OllamaModelAssessmentSchema })
  ),
  installMethod: z
    .enum(['brew', 'winget', 'manual'])
    .describe('How DorkOS can install Ollama here without a password; `manual` means it can’t.'),
});

/** Mirrors `OllamaModelCatalog`. */
const OllamaModelCatalogSchema = z.object({
  hardware: z.object({
    totalRamBytes: z.number(),
    vramBytes: z.number().nullable(),
    unifiedMemory: z.boolean(),
  }),
  models: z.array(OllamaModelAssessmentSchema),
});

/** Mirrors `CredentialCheckResult`: a key that is not accepted is still a `200`. */
const CredentialCheckResultSchema = z
  .discriminatedUnion('ok', [
    z.object({ ok: z.literal(true) }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(['rejected', 'unreachable', 'unexpected']),
      message: z.string().describe('One line a person can act on. It never holds the key.'),
    }),
  ])
  .openapi('CredentialCheckResult');

/** The refusals of a route that only a caller at this computer may use. */
const notHere = problemResponse('`operator_only`: not at this computer');

/** The refusals of a key check, which saves nothing. */
const checkRefusals = {
  403: problemResponse(
    '`operator_only`: not at this computer; `not_from_network`: a network sign-in, refused before ' +
      'the route'
  ),
  500: INTERNAL_ERROR_RESPONSE,
};

/** The refusals of a model setup write, which only the owner at this computer makes. */
const ownerRefusals = problemResponse(
  '`operator_only`: not at this computer, or a caller the front-door bar turns away (an agent, ' +
    'an API key, a program); `owner_only`: signed in, but not the owner; `person_only`: no ' +
    'person; `not_from_network`: a network sign-in, refused before the route'
);

/** The DorkOS model setup: its key, its credits models and its settings. */
function registerDoeSetupOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/runtimes/doe/credential',
    tags: TAGS,
    summary: 'Save the DorkOS model’s API key and settings',
    description:
      AT_THIS_COMPUTER +
      'Only the owner. Saves the key, bound to the endpoint in `inference`, and the settings ' +
      'with it. The answer never carries the key. An Anthropic subscription token is refused: ' +
      'it cannot run DorkOS agents.',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z
              .object({ inference: DoeInferenceConfigSchema, secret: z.string().min(1) })
              .strict(),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Saved',
        content: {
          'application/json': {
            schema: z.object({ ok: z.literal(true), hasKey: z.literal(true) }),
          },
        },
      },
      400: problemResponse(
        '`invalid_request`: no key, a subscription token, a source other than an API key, or ' +
          'settings that fail their checks'
      ),
      403: ownerRefusals,
      500: INTERNAL_ERROR_RESPONSE,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/runtimes/doe/credits-models',
    tags: TAGS,
    summary: 'List the models DorkOS credits offer',
    description:
      AT_THIS_COMPUTER +
      'The models credits can run in one wire format, and the credits endpoint for it, or ' +
      '`null` when no credits link serves that format. Names and limits only.',
    request: { query: z.object({ protocol: DoeProtocolSchema }) },
    responses: {
      200: {
        description: 'The credits models for that format',
        content: { 'application/json': { schema: DoeCreditsCatalogSchema } },
      },
      400: problemResponse('`invalid_request`: no `protocol`, or one not listed'),
      403: notHere,
      503: problemResponse('`temporarily_unavailable`: the credits models could not be read'),
    },
  });
  registry.registerPath({
    method: 'put',
    path: '/api/runtimes/doe/inference',
    tags: TAGS,
    summary: 'Change the DorkOS model’s settings',
    description:
      AT_THIS_COMPUTER +
      'Only the owner. Saves the model settings without a key. A saved key stays when the ' +
      'source is still an API key at the same endpoint; a key reference sent here is refused.',
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: DoeInferenceMetadataSchema } },
      },
    },
    responses: {
      200: {
        description: 'Saved',
        content: { 'application/json': { schema: z.object({ ok: z.literal(true) }) } },
      },
      400: problemResponse(
        '`invalid_request`: the model, endpoint or token limits fail their checks'
      ),
      403: ownerRefusals,
    },
  });
}

/** Local Ollama: is it here, and which models suit this computer. */
function registerOllamaOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/runtimes/opencode/ollama',
    tags: TAGS,
    summary: 'Find Ollama on this computer',
    description:
      AT_THIS_COMPUTER +
      'Whether Ollama is running, the models it has, each with an estimate of how well it runs ' +
      'here, and how DorkOS could install Ollama. A short check: an absent or stuck Ollama ' +
      'answers `running: false` quickly. No sign-in.',
    responses: {
      200: {
        description: 'What DorkOS found',
        content: { 'application/json': { schema: OllamaStatusSchema } },
      },
      403: notHere,
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/api/runtimes/opencode/ollama/models',
    tags: TAGS,
    summary: 'List the coding models DorkOS suggests for Ollama',
    description:
      AT_THIS_COMPUTER +
      'A short, fixed list of coding models, each with an estimate of how well it runs on this ' +
      'computer’s memory. An estimate, not a benchmark.',
    responses: {
      200: {
        description: 'The suggested models, and this computer’s memory',
        content: { 'application/json': { schema: OllamaModelCatalogSchema } },
      },
      403: notHere,
    },
  });
}

/** Trying a key against its own service, saving nothing. */
function registerCredentialChecksOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'post',
    path: '/api/runtimes/opencode/provider/credential/checks',
    tags: TAGS,
    summary: 'Try a key for OpenCode’s service',
    description:
      AT_THIS_COMPUTER +
      'Tries the key against the service it is for, the same check a save runs, and saves ' +
      'nothing. Leave `secret` out to try the saved key, which is only ever sent to the address ' +
      'it was saved for. A key that is not accepted is a `200` with `ok: false`. The answer ' +
      'never carries the key.',
    request: {
      body: {
        content: {
          'application/json': {
            schema: z.object({
              providerId: z.string().min(1),
              secret: z.string().min(1).optional(),
              baseURL: z.string().nullable().optional(),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'Whether the service accepted the key',
        content: { 'application/json': { schema: CredentialCheckResultSchema } },
      },
      400: problemResponse(
        '`invalid_request`: no service named, a service DorkOS can’t pass a key to, or no key ' +
          'sent and none saved'
      ),
      ...checkRefusals,
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/api/runtimes/{type}/credential/checks',
    tags: TAGS,
    summary: 'Try a runtime’s own key',
    description:
      AT_THIS_COMPUTER +
      'Tries Claude Code’s key against Anthropic, or Codex’s against OpenAI, and saves ' +
      'nothing. Leave `secret` out to try the saved key; only Claude Code has one DorkOS can ' +
      'try. A key that is not accepted is a `200` with `ok: false`.',
    request: {
      params: z.object({ type: z.string().describe('The runtime: `claude-code` or `codex`.') }),
      body: {
        content: {
          'application/json': { schema: z.object({ secret: z.string().min(1).optional() }) },
        },
      },
    },
    responses: {
      200: {
        description: 'Whether the service accepted the key',
        content: { 'application/json': { schema: CredentialCheckResultSchema } },
      },
      400: problemResponse(
        '`invalid_request`: the key is not a string, the runtime has no key of its own, or no ' +
          'key sent and none saved'
      ),
      ...checkRefusals,
    },
  });
}

/**
 * Register the runtime connect routes served by hand.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerRuntimesOpenApi(registry: OpenAPIRegistry): void {
  registerDoeSetupOpenApi(registry);
  registerOllamaOpenApi(registry);
  registerCredentialChecksOpenApi(registry);
}
