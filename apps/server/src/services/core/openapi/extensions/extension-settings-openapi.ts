/**
 * OpenAPI entries for a mini app's secret and setting writes
 * (`routes/extensions.ts`): removing a secret, saving a setting and putting one
 * back to its default. The two lists Settings → Extensions draws are capabilities
 * on the mount, which documents them (`extension-store-capabilities.ts`, DOR-4978).
 * Saving a secret (`PUT /api/extensions/{id}/secrets/{key}`) is documented
 * with the front-door writes. These entries describe what the routes answer;
 * they validate nothing.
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

const OkSchema = z.object({ ok: z.literal(true) });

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

/** The secret route this file documents: removing one. */
function registerSecretsOpenApi(registry: OpenAPIRegistry): void {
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

/** The setting routes: saving one, and putting one back to its default. */
function registerSettingsOpenApi(registry: OpenAPIRegistry): void {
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
