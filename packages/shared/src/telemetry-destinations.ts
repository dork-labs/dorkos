/**
 * Telemetry destinations an owner adds (DOR-5000): where usage data goes
 * besides, or instead of, dorkos.ai.
 *
 * Two kinds of shape live here:
 *
 * - **What config stores** (`telemetry.destinations`): each destination's
 *   address and, for a secret, only a reference to it. A reference is always
 *   `file:` plus a name the server mints, `telemetry-destination:<id>:<slot>`,
 *   so a stored destination can only ever point at its own secret in the
 *   encrypted store. `env:` and `keychain:` references are refused.
 * - **What the HTTP doors take and give**: an add or a change carries a secret
 *   once; no answer carries one back. A view says only whether a key is set
 *   and which header names are.
 *
 * @module shared/telemetry-destinations
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';

extendZodWithOpenApiOnce();

/** The most destinations an owner may add. */
export const TELEMETRY_DESTINATIONS_MAX = 5;

/** The most headers one OTLP destination may carry. */
export const TELEMETRY_DESTINATION_HEADERS_MAX = 10;

/** The longest name a destination may have. */
export const TELEMETRY_DESTINATION_NAME_MAX = 60;

/** The longest address a destination may have. */
const ADDRESS_MAX = 2048;

/** The longest secret value (a project key, a header value) a destination takes. */
const SECRET_MAX = 4096;

/** The formats a destination speaks. */
export const TELEMETRY_DESTINATION_FORMATS = ['dorkos', 'posthog', 'otlp'] as const;

/** One of {@link TELEMETRY_DESTINATION_FORMATS}. */
export type TelemetryDestinationFormat = (typeof TELEMETRY_DESTINATION_FORMATS)[number];

/** A destination's id: server-minted, never chosen by a caller. */
export const TELEMETRY_DESTINATION_ID_PATTERN = /^td_[a-z0-9]{8,32}$/;

/** The prefix of every secret name a destination holds in the encrypted store. */
export const TELEMETRY_DESTINATION_SECRET_PREFIX = 'telemetry-destination:';

/**
 * A stored secret reference: `file:telemetry-destination:<id>:<slot>`, where
 * the slot is `key` (a PostHog project key) or `header-<n>` (an OTLP header).
 */
const SECRET_REF_PATTERN = /^file:telemetry-destination:td_[a-z0-9]{8,32}:(?:key|header-\d)$/;

/**
 * The store name of one secret of one destination.
 *
 * @param id - The destination's id.
 * @param slot - `key`, or `header-<n>`.
 */
export function telemetryDestinationSecretName(id: string, slot: string): string {
  return `${TELEMETRY_DESTINATION_SECRET_PREFIX}${id}:${slot}`;
}

/**
 * Whether a stored reference belongs to this destination: the right prefix and
 * its own id, so a hand-edited config cannot point one destination at another's secret.
 *
 * @param id - The destination's id.
 * @param ref - The stored reference.
 */
export function isOwnTelemetryDestinationRef(id: string, ref: string): boolean {
  return (
    SECRET_REF_PATTERN.test(ref) &&
    ref.startsWith(`file:${TELEMETRY_DESTINATION_SECRET_PREFIX}${id}:`)
  );
}

/** A header name: an HTTP token, and none DorkOS sets itself. */
const HeaderNameSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/)
  .refine(
    (name) =>
      !['host', 'content-length', 'content-type', 'transfer-encoding', 'connection'].includes(
        name.toLowerCase()
      ),
    { message: 'DorkOS sets this header itself.' }
  );

/** A secret value as a caller types it once: one line, never stored as typed. */
const SecretValueSchema = z
  .string()
  .min(1)
  .max(SECRET_MAX)
  .regex(/^[^\r\n]*$/, 'must be one line');

/** An address as typed. Its scheme, host and form are checked by the server. */
const AddressSchema = z.string().min(1).max(ADDRESS_MAX);

const NameSchema = z.string().min(1).max(TELEMETRY_DESTINATION_NAME_MAX);

// ─── What config stores ─────────────────────────────────────────────────────

const StoredCommon = {
  id: z.string().regex(TELEMETRY_DESTINATION_ID_PATTERN),
  name: NameSchema.optional(),
  enabled: z.boolean(),
};

const SecretRefSchema = z.string().regex(SECRET_REF_PATTERN);

/** A stored destination, as `telemetry.destinations.list` holds it. */
export const StoredTelemetryDestinationSchema = z.discriminatedUnion('format', [
  z.object({ ...StoredCommon, format: z.literal('dorkos'), url: AddressSchema }),
  z.object({
    ...StoredCommon,
    format: z.literal('posthog'),
    host: AddressSchema,
    projectKeyRef: SecretRefSchema,
  }),
  z.object({
    ...StoredCommon,
    format: z.literal('otlp'),
    endpoint: AddressSchema,
    headers: z
      .array(z.object({ name: HeaderNameSchema, valueRef: SecretRefSchema }))
      .max(TELEMETRY_DESTINATION_HEADERS_MAX),
  }),
]);

/** One stored destination. */
export type StoredTelemetryDestination = z.infer<typeof StoredTelemetryDestinationSchema>;

/** `telemetry.destinations`: whether dorkos.ai stays one destination, and the owner's own. */
export const TelemetryDestinationsConfigSchema = z
  .object({
    /**
     * Whether consented usage data still goes to dorkos.ai beside the
     * destinations below. `DORKOS_TELEMETRY_SINK` on the server overrides it.
     */
    alsoSendToDorkos: z.boolean().default(true),
    /** The owner's own destinations, at most {@link TELEMETRY_DESTINATIONS_MAX}. */
    list: z.array(StoredTelemetryDestinationSchema).max(TELEMETRY_DESTINATIONS_MAX).default([]),
  })
  .default(() => ({ alsoSendToDorkos: true, list: [] }));

/** The stored `telemetry.destinations` block. */
export type TelemetryDestinationsConfig = z.infer<typeof TelemetryDestinationsConfigSchema>;

// ─── What the HTTP doors take ───────────────────────────────────────────────

const AddCommon = {
  name: NameSchema.optional().openapi({ description: 'A name to tell it apart in Settings.' }),
  enabled: z.boolean().optional().openapi({ description: 'Whether it receives data. Default on.' }),
};

const HeaderInputSchema = z.object({
  name: HeaderNameSchema.openapi({ description: 'The header name, sent as written.' }),
  value: SecretValueSchema.openapi({ description: 'The header value. Never sent back.' }),
});

/** The address field each format takes on an add. */
const ADDRESS_FIELD = { dorkos: 'url', posthog: 'host', otlp: 'endpoint' } as const;

/**
 * Adding a destination: its format, its address in that format's field, and
 * any secret, typed once. A field of another format is refused.
 */
export const TelemetryDestinationAddInputSchema = z
  .object({
    ...AddCommon,
    format: z.enum(TELEMETRY_DESTINATION_FORMATS).openapi({
      description: 'dorkos (a DorkOS-format ingest), posthog or otlp (OTLP/HTTP logs).',
    }),
    url: AddressSchema.optional().openapi({
      description: 'dorkos format: the base address of a DorkOS-format ingest.',
    }),
    host: AddressSchema.optional().openapi({
      description: 'posthog format: the PostHog address, with no path.',
    }),
    projectKey: SecretValueSchema.optional().openapi({
      description: 'posthog format: the project key. Never sent back.',
    }),
    endpoint: AddressSchema.optional().openapi({
      description: 'otlp format: the OTLP/HTTP base address; logs go to `<endpoint>/v1/logs`.',
    }),
    headers: z
      .array(HeaderInputSchema)
      .max(TELEMETRY_DESTINATION_HEADERS_MAX)
      .optional()
      .openapi({ description: 'otlp format: headers sent with each request, such as a key.' }),
  })
  .superRefine((input, ctx) => {
    const needs = ADDRESS_FIELD[input.format];
    for (const field of ['url', 'host', 'endpoint'] as const) {
      if (field === needs && input[field] === undefined) {
        ctx.addIssue({ code: 'custom', path: [field], message: `required for ${input.format}` });
      }
      if (field !== needs && input[field] !== undefined) {
        ctx.addIssue({ code: 'custom', path: [field], message: `not for ${input.format}` });
      }
    }
    if ((input.format === 'posthog') !== (input.projectKey !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['projectKey'], message: 'posthog only, and required' });
    }
    if (input.format !== 'otlp' && input.headers !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['headers'], message: 'otlp only' });
    }
  })
  .openapi('TelemetryDestinationAddInput');

/** An add, as parsed. */
export type TelemetryDestinationAddInput = z.infer<typeof TelemetryDestinationAddInputSchema>;

/** Changing a destination: any of its fields; its format stays. */
export const TelemetryDestinationUpdateInputSchema = z
  .object({
    id: z.string().regex(TELEMETRY_DESTINATION_ID_PATTERN).openapi({ description: 'Its id.' }),
    name: NameSchema.optional(),
    enabled: z.boolean().optional(),
    url: AddressSchema.optional().openapi({ description: 'A new address (dorkos format).' }),
    host: AddressSchema.optional().openapi({ description: 'A new address (posthog format).' }),
    endpoint: AddressSchema.optional().openapi({ description: 'A new address (otlp format).' }),
    projectKey: SecretValueSchema.optional().openapi({
      description: 'A new project key (posthog format). Never sent back.',
    }),
    headers: z
      .array(HeaderInputSchema)
      .max(TELEMETRY_DESTINATION_HEADERS_MAX)
      .optional()
      .openapi({ description: 'All its headers, replacing the old ones (otlp format).' }),
  })
  .openapi('TelemetryDestinationUpdateInput');

/** A change, as parsed. */
export type TelemetryDestinationUpdateInput = z.infer<typeof TelemetryDestinationUpdateInputSchema>;

/** Naming one destination. */
export const TelemetryDestinationIdInputSchema = z.object({
  id: z.string().regex(TELEMETRY_DESTINATION_ID_PATTERN).openapi({ description: 'Its id.' }),
});

/** Whether dorkos.ai stays a destination. */
export const TelemetryBuiltInInputSchema = z
  .object({
    alsoSendToDorkos: z.boolean().openapi({
      description: 'Whether consented usage data also goes to dorkos.ai.',
    }),
  })
  .openapi('TelemetryBuiltInInput');

// ─── What the HTTP doors give ───────────────────────────────────────────────

/** A destination as its owner sees it: never a secret. */
export const TelemetryDestinationViewSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    enabled: z.boolean(),
    format: z.enum(TELEMETRY_DESTINATION_FORMATS),
    address: z.string().openapi({ description: 'Where it sends: its url, host or endpoint.' }),
    keySet: z
      .boolean()
      .optional()
      .openapi({ description: 'Whether its project key is in the credential store now.' }),
    headerNames: z
      .array(z.string())
      .optional()
      .openapi({ description: 'The names of its headers; values are never sent back.' }),
    unencrypted: z.boolean().openapi({
      description: 'True for a plain http address on another computer.',
    }),
  })
  .openapi('TelemetryDestinationView');

/** One destination, as viewed. */
export type TelemetryDestinationView = z.infer<typeof TelemetryDestinationViewSchema>;

/** Where usage data goes, as this server is set up. */
export const TelemetrySinkViewSchema = z
  .object({
    builtIn: z.object({
      value: z.enum(['dorkos', 'posthog', 'none']).openapi({
        description:
          'The built-in destination: dorkos.ai, the PostHog in the environment, or none.',
      }),
      source: z.enum(['env', 'config']),
      envVar: z.literal('DORKOS_TELEMETRY_SINK').optional(),
    }),
    defaultOverride: z.boolean().openapi({
      description: 'True when DORKOS_TELEMETRY_DEFAULT=off keeps the per-build default off.',
    }),
    killSwitch: z.boolean().openapi({
      description: 'True when DO_NOT_TRACK or DORKOS_TELEMETRY_DISABLED stops everything.',
    }),
    envPosthog: z
      .object({ host: z.string().nullable(), keySet: z.boolean() })
      .nullable()
      .openapi({ description: 'The PostHog the environment names, when the sink is posthog.' }),
    destinations: z.array(TelemetryDestinationViewSchema),
  })
  .openapi('TelemetrySinkView');

/** The sink view. */
export type TelemetrySinkView = z.infer<typeof TelemetrySinkViewSchema>;

/** What a test send reports: never the destination's answer or headers. */
export const TelemetryDestinationTestResultSchema = z
  .object({
    ok: z.boolean(),
    status: z.number().int().optional().openapi({ description: 'The HTTP status, if any.' }),
    latencyMs: z.number().int().nonnegative(),
    reason: z
      .enum(['http-status', 'redirect', 'timeout', 'network', 'address', 'secret'])
      .optional()
      .openapi({ description: 'Why it failed.' }),
  })
  .openapi('TelemetryDestinationTestResult');

/** A test send's result. */
export type TelemetryDestinationTestResult = z.infer<typeof TelemetryDestinationTestResultSchema>;
