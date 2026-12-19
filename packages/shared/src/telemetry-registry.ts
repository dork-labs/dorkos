/**
 * The telemetry registry: every event DorkOS can send to dorkos.ai, in one list
 * (DOR-5001, analytics plan §7, ADR 261122-133041 "No content, ever").
 *
 * Each entry names the event, the strict Zod schema of exactly what leaves the
 * computer, who owns it, its tier, which consent channel gates it, when it is
 * sent and one plain line on why it is collected. Three things read it:
 *
 * - **Senders** check every payload with {@link checkTelemetryPayload} just
 *   before it leaves and send what it parsed. A payload that fails is dropped
 *   and counted, never sent, and never thrown into the app.
 * - **The ingest** on dorkos.ai validates with the very same schema objects, so
 *   an unknown key or a content key is refused there too.
 * - **The public /telemetry page** renders its event table from this list, so
 *   the page cannot drift from the code.
 *
 * The registry's own test walks every schema and fails on any key that names
 * content ({@link isTelemetryContentKey}), any string without a `max` of 64,
 * and any transform or coercion. Adding
 * an event means adding an entry here; `contributing/telemetry-events.md` says how.
 *
 * Feedback a person writes and sends is not telemetry and is not listed here
 * (ADR 261122-133041): its schemas live in `./telemetry-events`.
 *
 * Pure Zod, so it runs in the browser, on the server and on the Edge.
 *
 * @module telemetry-registry
 */

import { z } from 'zod';

import { HeartbeatPayloadSchema, type HeartbeatPayload } from './heartbeat-telemetry.js';
import {
  InstallTelemetryEventSchema,
  type InstallTelemetryEvent,
} from './marketplace-install-telemetry.js';
import type { AiSpanEvent, AiTraceEvent } from './telemetry-ai-trace.js';
import {
  GROUP_IDENTIFY_ENTRIES,
  GROUP_IDENTIFY_EXEMPTIONS,
  type InstallGroupIdentifyEvent,
} from './telemetry-group-identify.js';
import {
  ExceptionEventSchema,
  TELEMETRY_ENVELOPE_FIELDS,
  type AiGenerationEvent,
  type ExceptionEvent,
  type TelemetryEvent,
  type TelemetryEventName,
} from './telemetry-events.js';
import { AI_RUN_DATA_ENTRIES, AI_RUN_DATA_EXEMPTIONS } from './telemetry-registry-ai.js';
import {
  PRODUCT_LIFECYCLE_ENTRIES,
  PRODUCT_WORK_ENTRIES,
  usageEventSchema,
} from './telemetry-registry-product.js';

/**
 * How identifying an event may be. `anonymous-ok` events carry only the random
 * per-install id; `identified-only` events may only be sent for an install
 * linked to an account. `$groupidentify` is the one `identified-only` event (DOR-5009).
 */
export const TELEMETRY_TIERS = ['anonymous-ok', 'identified-only'] as const;

/** One of {@link TELEMETRY_TIERS}. */
export type TelemetryTier = (typeof TELEMETRY_TIERS)[number];

/**
 * The consent channels, named as their `telemetry.*` config keys. An event is
 * sent only while its channel is on.
 */
export const TELEMETRY_CHANNELS = [
  'heartbeat',
  'install',
  'usage',
  'errorReporting',
  'aiMetadata',
] as const;

/** One of {@link TELEMETRY_CHANNELS}. */
export type TelemetryChannel = (typeof TELEMETRY_CHANNELS)[number];

/**
 * The channel of the one event no setting turns on: the test an owner sends
 * to a destination they added, by pressing Test (DOR-5000). It is not a
 * config key, so no consent reader answers yes to it, and nothing but that
 * button sends it.
 */
export const TELEMETRY_OWNER_TEST_CHANNEL = 'owner-test';

/** The channel a registry entry names: a consent switch, or the owner's own test. */
export type TelemetryEntryChannel = TelemetryChannel | typeof TELEMETRY_OWNER_TEST_CHANNEL;

/** The name of the event an owner's Test button sends to one destination (DOR-5000). */
export const TELEMETRY_DESTINATION_TEST_EVENT = 'telemetry_destination_test';

/**
 * The test event: the envelope and no properties at all, so it says only that
 * a destination works.
 */
export const TelemetryDestinationTestEventSchema = z.strictObject({
  event: z.literal(TELEMETRY_DESTINATION_TEST_EVENT),
  properties: z.strictObject({}),
  ...TELEMETRY_ENVELOPE_FIELDS,
});

/** A checked test event. */
export type TelemetryDestinationTestEvent = z.infer<typeof TelemetryDestinationTestEventSchema>;

/**
 * The envelope every event sent to `/api/telemetry/events` carries around its
 * `event` and `properties`: the anonymous per-install id, the time it happened
 * and the DorkOS version. The heartbeat and install payloads predate it and
 * carry the same two ids under their own names (`instanceId`/`installId` and
 * `dorkosVersion`), with no timestamp.
 */
export const TelemetryEnvelopeSchema = z.strictObject(TELEMETRY_ENVELOPE_FIELDS);

/** The exact wire type of each usage event, by name. */
type UsageWirePayloads = { [N in TelemetryEventName]: Extract<TelemetryEvent, { event: N }> };

/** The exact wire type of each registered event, by registry name. */
export interface TelemetryWirePayloads extends UsageWirePayloads {
  heartbeat_sent: HeartbeatPayload;
  package_installed: InstallTelemetryEvent;
  $groupidentify: InstallGroupIdentifyEvent;
  $exception: ExceptionEvent;
  $ai_generation: AiGenerationEvent;
  $ai_trace: AiTraceEvent;
  $ai_span: AiSpanEvent;
  telemetry_destination_test: TelemetryDestinationTestEvent;
}

/** The name of a registered event. */
export type TelemetryRegistryName = keyof TelemetryWirePayloads;

/** The registered events sent to `/api/telemetry/events`: those with an `event` field. */
export type TelemetryIngestEventName = Exclude<
  {
    [N in TelemetryRegistryName]: TelemetryWirePayloads[N] extends { event: string } ? N : never;
  }[TelemetryRegistryName],
  typeof TELEMETRY_DESTINATION_TEST_EVENT
>;

/**
 * A Zod object schema. It must be strict at every level: the type cannot tell a
 * strict object from a loose one, so the registry test checks it instead.
 */
type StrictObjectSchema = z.ZodObject;

/** One event DorkOS can send. */
export interface TelemetryRegistryEntry {
  /**
   * The event's name: the `event` field on the wire for events sent to
   * `/api/telemetry/events`, and the registry's own name for the heartbeat and
   * install payloads, which have no `event` field.
   */
  name: TelemetryRegistryName;
  /** Exactly what leaves the computer, strict at every level. */
  schema: StrictObjectSchema;
  /** Who answers for the event and decides changes to it. */
  owner: string;
  /** How identifying the event may be. */
  tier: TelemetryTier;
  /** The consent channel that gates it, or the owner's own test. */
  channel: TelemetryEntryChannel;
  /** When it is sent, in plain words (shown on /telemetry). */
  when: string;
  /** Why it is collected, in one plain line (shown on /telemetry). */
  why: string;
}

/** Every event DorkOS can send, in the order the /telemetry page lists them. */
export const TELEMETRY_REGISTRY: readonly TelemetryRegistryEntry[] = [
  {
    name: 'heartbeat_sent',
    schema: HeartbeatPayloadSchema,
    owner: 'DorkOS PM',
    tier: 'anonymous-ok',
    channel: 'heartbeat',
    when: 'About once a day while DorkOS runs.',
    why: 'Lets us roughly count how many people run DorkOS.',
  },
  {
    name: 'package_installed',
    schema: InstallTelemetryEventSchema,
    owner: 'DorkOS Marketplace',
    tier: 'anonymous-ok',
    channel: 'install',
    when: 'After each marketplace install or update.',
    why: 'Ranks marketplace packages and shows which installs fail.',
  },
  {
    name: 'app_started',
    schema: usageEventSchema('app_started'),
    owner: 'DorkOS PM',
    tier: 'anonymous-ok',
    channel: 'usage',
    when: 'Each time DorkOS starts.',
    why: 'Shows which platforms DorkOS runs on, and how many agent runtimes people turn on.',
  },
  {
    name: 'session_created',
    schema: usageEventSchema('session_created'),
    owner: 'DorkOS PM',
    tier: 'anonymous-ok',
    channel: 'usage',
    when: "When a new chat starts, yours or an agent's.",
    why: 'Shows which agent runtimes people use.',
  },
  {
    name: 'first_run_completed',
    schema: usageEventSchema('first_run_completed'),
    owner: 'DorkOS PM',
    tier: 'anonymous-ok',
    channel: 'usage',
    when: 'Once per install, after you finish or skip setup.',
    why: 'Shows whether people get through setup, and which install link brought them.',
  },
  {
    name: 'instance_active',
    schema: usageEventSchema('instance_active'),
    owner: 'DorkOS PM',
    tier: 'anonymous-ok',
    channel: 'usage',
    when: 'At most once a day while DorkOS runs.',
    why: 'Counts how many installs are in use each day.',
  },
  // Buckets only (`./telemetry-snapshot`). A linked install also sets the same
  // values on its person; with several computers on one account, the newest
  // snapshot wins field by field. `tunnelRunning` and `pushOn` are facts about
  // a workspace, not about who someone is.
  {
    name: 'workspace_snapshot',
    schema: usageEventSchema('workspace_snapshot'),
    owner: 'DorkOS PM',
    tier: 'anonymous-ok',
    channel: 'usage',
    when: 'At most once a day while DorkOS runs.',
    why: 'Shows, in rough ranges, how people set DorkOS up: agents, rooms, connections and mini apps.',
  },
  ...PRODUCT_LIFECYCLE_ENTRIES,
  ...PRODUCT_WORK_ENTRIES,
  ...GROUP_IDENTIFY_ENTRIES,
  {
    name: '$exception',
    schema: ExceptionEventSchema,
    owner: 'DorkOS QA',
    tier: 'anonymous-ok',
    channel: 'errorReporting',
    when: 'When something in DorkOS crashes.',
    why: 'Lets us find and fix crashes without asking you for log files.',
  },
  ...AI_RUN_DATA_ENTRIES,
  {
    name: TELEMETRY_DESTINATION_TEST_EVENT,
    schema: TelemetryDestinationTestEventSchema,
    owner: 'DorkOS PM',
    tier: 'anonymous-ok',
    channel: TELEMETRY_OWNER_TEST_CHANNEL,
    when: 'Only when you press Test on a place you added, and only to that place.',
    why: 'Shows the place you added receives data. It never comes to us.',
  },
];

/** Look up an entry by name; `undefined` for a name the registry does not list. */
export function findTelemetryEntry(name: string): TelemetryRegistryEntry | undefined {
  return TELEMETRY_REGISTRY.find((entry) => entry.name === name);
}

/**
 * Whether a value names a registered event sent to `/api/telemetry/events`,
 * which the ingest validates with that entry's schema. The owner's test event
 * is not one: only its Test button sends it, to that one destination, so the
 * ingest and the dispatcher both drop it.
 *
 * @param name - Usually a payload's `event` field, not yet trusted.
 */
export function isTelemetryIngestEventName(name: unknown): name is TelemetryIngestEventName {
  if (typeof name !== 'string') return false;
  const entry = findTelemetryEntry(name);
  return (
    entry !== undefined &&
    'event' in entry.schema.shape &&
    entry.channel !== TELEMETRY_OWNER_TEST_CHANNEL
  );
}

/**
 * The fields an entry carries, as the /telemetry page lists them: the keys of
 * `properties` for an event sent to `/api/telemetry/events` (the envelope is
 * the same for all of them), and every top-level key for the heartbeat and
 * install payloads.
 *
 * @param entry - The registry entry.
 */
export function telemetryEntryFields(entry: TelemetryRegistryEntry): string[] {
  const properties = entry.schema.shape.properties;
  if (properties instanceof z.ZodObject) return Object.keys(properties.shape);
  return Object.keys(entry.schema.shape);
}

// --- Content keys ------------------------------------------------------------

/**
 * Words that name content, a place or a person. A key made of any of these
 * words (split on `_`, `.`, `-` and camelCase, so `filePath`, `agent_name` and
 * `repoUrl` all match) is a content key and may not appear in any registry
 * schema, unless an exemption says why. Whole words only: `tokens` (a count)
 * is fine, `token` is not.
 */
export const TELEMETRY_CONTENT_WORDS: ReadonlySet<string> = new Set([
  // What someone wrote, or what an agent read or wrote.
  'prompt',
  'prompts',
  'message',
  'messages',
  'content',
  'contents',
  'text',
  'body',
  'title',
  'description',
  'transcript',
  'reply',
  'comment',
  'query',
  'args',
  'arguments',
  'result',
  'results',
  'input',
  'output',
  'tool',
  'tools',
  'command',
  'cmd',
  'stdout',
  'stderr',
  'diff',
  'snippet',
  'code',
  'summary',
  // Where something lives.
  'path',
  'paths',
  'url',
  'urls',
  'uri',
  'href',
  'file',
  'files',
  'filename',
  'cwd',
  'dir',
  'directory',
  'folder',
  'repo',
  'repository',
  'branch',
  'host',
  'hostname',
  'ip',
  // Who someone is: an agent's, a room's or a person's name.
  'name',
  'username',
  'email',
  'phone',
  'address',
  'contact',
  // Secrets and the environment.
  'token',
  'secret',
  'password',
  'key',
  'credential',
  'credentials',
  'cookie',
  'env',
]);

/**
 * Whole keys refused even though their words alone would pass: PostHog's and
 * OpenTelemetry's content fields for AI runs (analytics plan §6, §10).
 */
export const TELEMETRY_CONTENT_KEYS: ReadonlySet<string> = new Set([
  '$ai_input',
  '$ai_output_choices',
  '$ai_input_state',
  '$ai_output_state',
  '$ai_tools',
  '$ai_error',
  'gen_ai.input.messages',
  'gen_ai.output.messages',
]);

/**
 * Whether a property key names content, a place, a person or a secret.
 *
 * @param key - A property key as it appears on the wire.
 */
export function isTelemetryContentKey(key: string): boolean {
  if (TELEMETRY_CONTENT_KEYS.has(key)) return true;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((word) => TELEMETRY_CONTENT_WORDS.has(word));
}

/**
 * Why a field may break one registry rule. `key` waives the content-key rule
 * (the key has a content word in it, but the value is not content); `length`
 * waives the rule that every string has a `max` of 64 or less. A pattern never
 * counts as a length bound. Each waives only the rule it names.
 */
export interface TelemetryFieldExemption {
  /** Why this key may contain a content word. */
  key?: string;
  /** Why this string may run past 64 characters. */
  length?: string;
}

/**
 * The few fields that break a registry rule on purpose, each with its reason.
 * Keyed by entry name, then by the field's path (`[]` marks an array item).
 * The registry test fails on an exemption no schema uses, so a stale one
 * cannot linger.
 */
export const TELEMETRY_FIELD_EXEMPTIONS: Readonly<
  Partial<Record<TelemetryRegistryName, Readonly<Record<string, TelemetryFieldExemption>>>>
> = {
  package_installed: {
    packageName: {
      key: 'Sent as written only for packages from the public marketplaces DorkOS ships with; any other name leaves as a one-way hash (DOR-4993).',
    },
    errorCode: {
      key: 'An error class name such as NetworkError, held to INSTALL_ERROR_CODE_PATTERN; never an error message or code text.',
    },
  },
  $exception: {
    'properties.$exception_list[].type': {
      length:
        'An error class name, up to 128 characters, held to EXCEPTION_TYPE_PATTERN: no spaces, paths or messages.',
    },
    'properties.$exception_list[].stacktrace.frames[].filename': {
      key: 'A file inside DorkOS or a library, relative to the repo. The scrubber removes home folders and full paths first.',
      length: 'Repo-relative paths into dependencies can run past 64 characters; capped at 1,024.',
    },
    'properties.$exception_list[].stacktrace.frames[].function': {
      length:
        'A function name in DorkOS or a library, capped at 1,024 characters. Never source code.',
    },
  },
  agent_turn_completed: {
    'properties.toolCalls': { key: 'A count bucket, such as 2-5. Never a tool name or its input.' },
    'properties.toolKinds': {
      key: 'Kinds from a fixed list, such as read or shell. Never a tool name or its input.',
    },
  },
  ...AI_RUN_DATA_EXEMPTIONS,
  ...GROUP_IDENTIFY_EXEMPTIONS,
};

// --- The send-side check -----------------------------------------------------

/**
 * The field paths where a payload breaks its registry entry: paths only, never
 * values, so they are safe to print. An unknown key is named by its own path.
 * An empty list means the payload passes; a name the registry does not list
 * gives `['(no registry entry)']`.
 *
 * @param name - The registry entry's name.
 * @param payload - The payload to check.
 */
export function telemetryRegistryIssues(name: string, payload: unknown): string[] {
  const entry = findTelemetryEntry(name);
  if (!entry) return ['(no registry entry)'];
  const result = entry.schema.safeParse(payload);
  if (result.success) return [];
  const paths = result.error.issues.flatMap((issue) => {
    const base = issue.path.map(String);
    const keys = issue.code === 'unrecognized_keys' ? issue.keys.map((k) => [...base, k]) : [base];
    return keys.map((parts) => parts.join('.') || '(root)');
  });
  return [...new Set(paths)];
}

/**
 * Parse a payload against its registry entry. Returns the parsed payload, which
 * is what to send or forward, or `null` when it does not match. Counts nothing:
 * the ingest uses it; senders use {@link checkTelemetryPayload}.
 *
 * @param name - The registry entry's name.
 * @param payload - The payload to parse.
 */
export function parseTelemetryPayload<N extends TelemetryRegistryName>(
  name: N,
  payload: unknown
): TelemetryWirePayloads[N] | null {
  const result = findTelemetryEntry(name)?.schema.safeParse(payload);
  return result?.success ? (result.data as TelemetryWirePayloads[N]) : null;
}

/** The line a sender prints in debug mode when it drops a payload. */
export function formatTelemetryDrop(name: string, paths: readonly string[]): string {
  return `dropped: ${name}, failed registry check at ${paths.join(', ')}`;
}

const dropCounts = new Map<string, number>();

let dropListener: ((name: string) => void) | null = null;

/**
 * Install the one listener told the name of every payload
 * {@link checkTelemetryPayload} drops. A listener that throws is ignored.
 *
 * @param listener - Called with the entry's name; `null` removes it.
 */
export function setTelemetryDropListener(listener: ((name: string) => void) | null): void {
  dropListener = listener;
}

/**
 * The check every sender runs just before a payload leaves: a strict parse
 * against the payload's registry entry. Returns the parsed payload, which is
 * what the sender sends, or `null` when it fails. A payload that fails is
 * counted under its name ({@link telemetryDropCounts}) and must be dropped.
 * Never throws.
 *
 * @param name - The registry entry's name (for a usage event, its `event`).
 * @param payload - Exactly what would be sent.
 * @param onDrop - Called with the failing field paths (never values) when the
 *   payload is dropped; senders print them in debug mode.
 */
export function checkTelemetryPayload<N extends TelemetryRegistryName>(
  name: N,
  payload: unknown,
  onDrop?: (paths: string[]) => void
): TelemetryWirePayloads[N] | null {
  const parsed = parseTelemetryPayload(name, payload);
  if (parsed !== null) return parsed;
  dropCounts.set(name, (dropCounts.get(name) ?? 0) + 1);
  try {
    dropListener?.(name);
  } catch {
    // Counting a drop must never break the sender.
  }
  onDrop?.(telemetryRegistryIssues(name, payload));
  return null;
}

/** How many payloads {@link checkTelemetryPayload} has refused in this process, by name. */
export function telemetryDropCounts(): Readonly<Record<string, number>> {
  return Object.fromEntries(dropCounts);
}
