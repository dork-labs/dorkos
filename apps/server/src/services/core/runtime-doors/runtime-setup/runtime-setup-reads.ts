/**
 * The runtime setup reads that ask only where the caller is, as capabilities the mount serves on
 * the paths the app always used (ADR 261123-170830, DOR-4978):
 *
 * | Capability                       | Path                                      |
 * | -------------------------------- | ----------------------------------------- |
 * | `runtimes.list_doe_credits_models` | `GET /api/runtimes/doe/credits-models`  |
 * | `runtimes.find_ollama`           | `GET /api/runtimes/opencode/ollama`       |
 * | `runtimes.list_ollama_models`    | `GET /api/runtimes/opencode/ollama/models` |
 *
 * **Only at this computer** (`http.callerBar: 'place'`), in each hand route's own sentence, before
 * the input is read, on the REST path and on `/invoke`. The hand routes never asked who was
 * calling, so neither does the bar. No answer holds a key or an account.
 *
 * @module services/core/runtime-doors/runtime-setup/runtime-setup-reads
 */
import { z } from 'zod';
import { ModelTierSchema } from '@dorkos/shared/schemas';
import { DoeCreditsCatalogSchema, DoeProtocolSchema } from '@dorkos/shared/runtime-connect-schemas';

import {
  defineCapability,
  ownRefusals,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import { orUnexpectedFault, UNEXPECTED_FAULT_ERRORS } from '../chat-doors/unexpected-chat-fault.js';
import { runtimeSetup } from './runtime-setup-port.js';

/** Why these sit in no permission area, for the catalog. */
const AREA_NOTE = 'what the runtime setup screens find on this computer; it changes nothing';

/** What the connect routes tell a caller elsewhere. */
const CONNECT_HERE = {
  callerBar: 'place',
  placeSentence: 'Runtime connect actions are only available on this computer.',
} as const;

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

/** Mirrors `OllamaStatus`, with the two fields only this read adds. */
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

const creditsRefusals = ownRefusals({
  CREDITS_MODELS_UNAVAILABLE: {
    status: 503,
    code: 'temporarily_unavailable',
    detail: 'DorkOS credits models are unavailable.',
    when: 'the credits models could not be read',
  },
});

/** `runtimes.list_doe_credits_models`: the models DorkOS credits offer in one wire format. */
const listDoeCreditsModelsCapability = defineCapability({
  id: 'runtimes.list_doe_credits_models',
  title: 'List the models DorkOS credits offer',
  description:
    'The models credits can run in one wire format, and the credits endpoint for it, or `null` ' +
    'when no credits link serves that format. Names and limits only. Only at this computer.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({ protocol: DoeProtocolSchema.describe('The wire format.') }),
  output: DoeCreditsCatalogSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/runtimes/doe/credits-models',
      callerBar: 'place',
      placeSentence: 'Model setup is only available on this computer.',
      inputRefusal: { detail: 'Choose a model protocol.', issues: true },
    },
  },
  httpErrors: creditsRefusals.httpErrors,
  invoke: async (_deps, { protocol }) => {
    const setup = runtimeSetup();
    try {
      return await setup.creditsModels(protocol);
    } catch {
      // As the hand route: the fixed sentence, and no log line.
      throw creditsRefusals.refuse('CREDITS_MODELS_UNAVAILABLE');
    }
  },
});

/** `runtimes.find_ollama`: whether Ollama is here, and what it has. */
const findOllamaCapability = defineCapability({
  id: 'runtimes.find_ollama',
  title: 'Find Ollama on this computer',
  description:
    'Whether Ollama is running, the models it has, each with an estimate of how well it runs ' +
    'here, and how DorkOS could install Ollama. A short check: an absent or stuck Ollama answers ' +
    '`running: false` quickly. No sign-in. Only at this computer.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: OllamaStatusSchema,
  surfaces: { http: { method: 'get', path: '/api/runtimes/opencode/ollama', ...CONNECT_HERE } },
  httpErrors: UNEXPECTED_FAULT_ERRORS,
  invoke: () => orUnexpectedFault('runtimes.find_ollama', async () => runtimeSetup().findOllama()),
});

/** `runtimes.list_ollama_models`: the coding models DorkOS suggests for Ollama. */
const listOllamaModelsCapability = defineCapability({
  id: 'runtimes.list_ollama_models',
  title: 'List the coding models DorkOS suggests for Ollama',
  description:
    'A short, fixed list of coding models, each with an estimate of how well it runs on this ' +
    'computer’s memory. An estimate, not a benchmark. Only at this computer.',
  tier: 'observe',
  area: null,
  areaNote: AREA_NOTE,
  input: z.object({}),
  output: OllamaModelCatalogSchema,
  surfaces: {
    http: { method: 'get', path: '/api/runtimes/opencode/ollama/models', ...CONNECT_HERE },
  },
  httpErrors: UNEXPECTED_FAULT_ERRORS,
  invoke: () =>
    orUnexpectedFault('runtimes.list_ollama_models', async () => runtimeSetup().ollamaModels()),
});

/** The runtime setup reads anyone at this computer may make; in the runtime reads' domain. */
export const runtimeSetupReadCapabilities: readonly CapabilityDefinition[] = [
  listDoeCreditsModelsCapability,
  findOllamaCapability,
  listOllamaModelsCapability,
];
