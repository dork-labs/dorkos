import { z } from 'zod';

import { TimestampSchema, UNRECOGNISED } from './primitives.js';

/*
 * The service asking a hub to sign everyone out.
 *
 * The request rides the hub's assignment (`GET /v1/hubs/self/assignment`), the
 * one read every hub makes on waking and while it serves, so a hub that was
 * asleep sees it as soon as it wakes. There is no separate command.
 *
 * The assignment carries a counter, `sessionsEndEpoch`, which only rises. When
 * it is above the one the hub last applied, the hub ends every sign-in session
 * and API key, asks its linked computers to re-key, records that in its audit
 * trail, and only then serves and confirms. The confirmation echoes the counter
 * and lists the kinds of secret the owner saved since `sessionsEndExposureSince`
 * (never a value, never a free-text name), so the owner can be told what to
 * rotate. An absent counter asks nothing.
 *
 * Use: an operator's response to a suspected credential leak, and later "sign
 * out everywhere".
 */

/** The most entries a confirmation lists; a hub with more sends the newest. */
export const HUB_SECRET_SETTINGS_WRITTEN_MAX = 200;

/** The longest value a kind or provider may be on the wire, known or not. */
const NAME_PART_MAX = 64;

/**
 * What kind of secret the owner saved. A fixed list, so a confirmation can
 * never carry a name somebody typed.
 */
export const HubSecretSettingKindSchema = z
  .enum([
    'provider-key',
    'connector-token',
    'bot-token',
    'webhook-secret',
    'mcp-secret',
    'telemetry-key',
    'extension-secret',
    'access-token',
  ])
  .describe('The kind of secret the owner saved.');

/** What kind of secret the owner saved. */
export type HubSecretSettingKind = z.infer<typeof HubSecretSettingKindSchema>;

/**
 * Who the secret is for. A fixed list; a secret for something not listed here
 * (an MCP server, a model endpoint the owner named) is sent by its general
 * group (`mcp`, `custom-endpoint`), never by its name.
 */
export const HubSecretSettingProviderSchema = z
  .enum([
    'anthropic',
    'openai',
    'openrouter',
    'custom-endpoint',
    'composio',
    'nango',
    'telegram',
    'slack',
    'webhook',
    'mcp',
    'posthog',
    'otlp',
    'extension',
    'tunnel',
    'dorkos',
  ])
  .describe('Who the secret is for.');

/** Who the secret is for. */
export type HubSecretSettingProvider = z.infer<typeof HubSecretSettingProviderSchema>;

/**
 * A known member, or {@link UNRECOGNISED} for a value a newer hub added. The
 * unknown value is dropped, never kept, so no free text reaches the service's
 * records or the owner's mail; a value longer than a name part fails.
 */
function cappedTolerantEnum<T extends z.ZodEnum>(known: T) {
  return z.union([
    known,
    z
      .string()
      .max(NAME_PART_MAX)
      .transform((): typeof UNRECOGNISED => UNRECOGNISED)
      .describe('A value this release does not know. It reads as unrecognised.'),
  ]);
}

/**
 * One secret the owner saved through the hub since the exposure began: its
 * kind, who it is for, and when. Never its value and never its name. Anyone
 * showing it renders it as plain text, never as a link.
 */
export const HubSecretSettingWrittenSchema = z
  .object({
    kind: cappedTolerantEnum(HubSecretSettingKindSchema),
    provider: cappedTolerantEnum(HubSecretSettingProviderSchema),
    writtenAt: TimestampSchema.describe('When the owner saved it.'),
  })
  .describe('A secret the owner saved since the exposure began: kind, provider and time only.');

/** A secret the owner saved since the exposure began. */
export type HubSecretSettingWritten = z.infer<typeof HubSecretSettingWrittenSchema>;

/**
 * The counter on an assigned assignment. It only rises; absent asks nothing. A hub
 * whose applied counter is lower ends every session before it serves.
 */
export const HubSessionsEndEpochSchema = z
  .number()
  .int()
  .nonnegative()
  .describe(
    'Raised by the service to ask the hub to end every sign-in session and API key and re-key its computers. Only rises; absent asks nothing.'
  );

/** The fields the assignment carries for a sign-out request. */
export const hubSessionsEndAssignmentFields = {
  sessionsEndEpoch: HubSessionsEndEpochSchema.optional(),
  sessionsEndExposureSince: TimestampSchema.optional().describe(
    'When the exposure may have started. Computers linked since then are dropped, not re-keyed, and secrets saved since then are listed in the confirmation.'
  ),
};

/** The fields the confirm request carries back. */
export const hubSessionsEndConfirmFields = {
  sessionsEndEpoch: HubSessionsEndEpochSchema.optional().describe(
    'The highest counter the hub has applied. The service refuses one above the counter it raised.'
  ),
  secretSettingsWrittenSince: z
    .array(HubSecretSettingWrittenSchema)
    .max(HUB_SECRET_SETTINGS_WRITTEN_MAX)
    .optional()
    .describe(
      'The secrets the owner saved since the exposure began, by kind and provider only, so the owner can be told what to rotate.'
    ),
};
