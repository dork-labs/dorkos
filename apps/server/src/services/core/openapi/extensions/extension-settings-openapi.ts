/**
 * OpenAPI entries for a mini app's declared secrets and settings
 * (`routes/extensions.ts`): the lists Settings → Extensions draws, and
 * removing a secret, saving a setting and putting one back to its default.
 * Saving a secret (`PUT /api/extensions/{id}/secrets/{key}`) is documented
 * with the front-door writes. These entries describe what the routes answer;
 * they validate nothing. The routes move onto capabilities in DOR-5549.
 *
 * @module services/core/openapi/extensions/extension-settings-openapi
 */
import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { problemResponse as error } from '../problem-openapi.js';

const TAGS = ['Extensions'];

const json = <T extends z.ZodType>(schema: T) => ({ 'application/json': { schema } });

/** Who may write here, said once. */
const WRITE_BAR =
  'A write needs a person or an agent: an agent that names itself, or with Require login on ' +
  'the person’s session cookie. With login off a local caller passes. Recorded in Activity, ' +
  'naming the agent when one wrote it, only when something changed.';

/**
 * The extension API's stamp, which a write may carry. It is a claim the
 * caller makes, not a proof: page code that leaves it out reads as the
 * person's own Settings UI.
 */
const extensionClaimHeader = z.object({
  'x-dorkos-extension': z
    .string()
    .optional()
    .describe(
      'The mini app the caller says it is, stamped by the extension API. A claim, not a proof: ' +
        'a write that carries it must name the mini app in the path, or it is refused, and a ' +
        'write without it is judged as the person’s.'
    ),
});

const extensionIdParam = z.object({ id: z.string().describe('The mini app’s id.') });
const keyParams = extensionIdParam.extend({
  key: z.string().describe('The key the mini app’s manifest declares.'),
});

const SettingValueSchema = z.union([z.string(), z.number(), z.boolean()]);

const ExtensionSecretStatusSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    description: z.string().optional(),
    required: z.boolean(),
    isSet: z.boolean().describe('Whether a value is saved. The value itself is never returned.'),
  })
  .openapi('ExtensionSecretStatus');

const ExtensionSettingValueSchema = z
  .object({
    key: z.string(),
    type: z.enum(['text', 'number', 'boolean', 'select']),
    label: z.string(),
    description: z.string().optional(),
    placeholder: z.string().optional(),
    group: z.string().optional(),
    value: SettingValueSchema.nullable().describe(
      'The saved value, else the manifest’s default, else null.'
    ),
    isDefault: z.boolean().describe('True when nothing is saved for this key.'),
    options: z
      .array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]) }))
      .optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .openapi('ExtensionSettingValue');

const OkSchema = z.object({ ok: z.literal(true) });

/** The refusals every read here gives. */
const readRefusals = {
  400: error('`invalid_request`: not a valid mini app id'),
  404: error('`not_found`: no such mini app is installed'),
  500: error('`internal_error`: the saved values could not be read'),
};

/** The refusals every write here gives. */
const writeRefusals = {
  400: error('`invalid_request`: not a valid mini app id'),
  403: error(
    '`forbidden`: the `X-DorkOS-Extension` stamp names another mini app; `person_only`: no ' +
      'agent identity and, with Require login on, no session cookie; `not_from_network`: sent from ' +
      'another device on the network'
  ),
  404: error('`not_found`: no such mini app is installed'),
  500: error('`internal_error`: the change could not be saved'),
};

/** The secret routes this file documents: the list, and removing one. */
function registerSecretsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/secrets',
    tags: TAGS,
    summary: 'List a mini app’s secrets and whether each is set',
    description:
      'The secrets the mini app’s manifest declares, in manifest order, each with whether a ' +
      'value is saved. Never returns a value.',
    request: { params: extensionIdParam },
    responses: {
      200: {
        description: 'The declared secrets',
        content: json(z.array(ExtensionSecretStatusSchema)),
      },
      ...readRefusals,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/extensions/{id}/secrets/{key}',
    tags: TAGS,
    summary: 'Remove a mini app’s secret',
    description:
      'Removes the saved value. Answers the same whether or not one was saved, or the key is ' +
      `declared. ${WRITE_BAR}`,
    request: { params: keyParams, headers: extensionClaimHeader },
    responses: {
      200: { description: 'Removed, or nothing was saved', content: json(OkSchema) },
      ...writeRefusals,
    },
  });
}

/** The setting routes: the list, saving one, and putting one back to its default. */
function registerSettingsOpenApi(registry: OpenAPIRegistry): void {
  registry.registerPath({
    method: 'get',
    path: '/api/extensions/{id}/settings',
    tags: TAGS,
    summary: 'List a mini app’s settings with their values',
    description:
      'The settings the mini app’s manifest declares, in manifest order, each with its saved ' +
      'value or its default.',
    request: { params: extensionIdParam },
    responses: {
      200: {
        description: 'The declared settings',
        content: json(z.array(ExtensionSettingValueSchema)),
      },
      ...readRefusals,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/extensions/{id}/settings/{key}',
    tags: TAGS,
    summary: 'Save a mini app’s setting',
    description:
      'Saves one declared setting. Its secrets are saved apart, through ' +
      `\`PUT /api/extensions/{id}/secrets/{key}\`. ${WRITE_BAR}`,
    request: {
      params: keyParams,
      headers: extensionClaimHeader,
      body: { required: true, content: json(z.object({ value: SettingValueSchema })) },
    },
    responses: {
      200: { description: 'Saved', content: json(OkSchema) },
      ...writeRefusals,
      400: error(
        '`invalid_request`: not a valid mini app id, the body is not `{ value }` with a string, ' +
          'number or boolean (`issues` lists the fields), or the manifest declares no such setting'
      ),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/extensions/{id}/settings/{key}',
    tags: TAGS,
    summary: 'Put a mini app’s setting back to its default',
    description:
      'Removes the saved value, so the manifest’s default applies. Answers the same whether or ' +
      `not one was saved, or the key is declared. ${WRITE_BAR}`,
    request: { params: keyParams, headers: extensionClaimHeader },
    responses: {
      200: { description: 'Back to its default', content: json(OkSchema) },
      ...writeRefusals,
    },
  });
}

/**
 * Register a mini app's secret and setting routes on the OpenAPI registry.
 *
 * @param registry - The server's OpenAPI registry.
 */
export function registerExtensionSettingsOpenApi(registry: OpenAPIRegistry): void {
  registerSecretsOpenApi(registry);
  registerSettingsOpenApi(registry);
}
