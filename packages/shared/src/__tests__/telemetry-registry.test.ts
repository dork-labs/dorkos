import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { UserConfigSchema } from '../config-schema.js';
import { HeartbeatPayloadSchema } from '../heartbeat-telemetry.js';
import { InstallTelemetryEventSchema } from '../marketplace-install-telemetry.js';
import { HEARTBEAT_PAYLOAD_EXAMPLE, INSTALL_PAYLOAD_EXAMPLE } from '../telemetry-payloads.js';
import { AiSpanEventSchema, AiTraceEventSchema } from '../telemetry-ai-trace.js';
import { InstallGroupIdentifyEventSchema } from '../telemetry-group-identify.js';
import {
  AiGenerationEventSchema,
  ExceptionEventSchema,
  TELEMETRY_EVENT_NAMES,
  TelemetryEventSchema,
} from '../telemetry-events.js';
import {
  TELEMETRY_CHANNELS,
  TELEMETRY_FIELD_EXEMPTIONS,
  formatTelemetryDrop,
  type TelemetryFieldExemption,
  type TelemetryRegistryName,
  TELEMETRY_REGISTRY,
  TelemetryEnvelopeSchema,
  isTelemetryContentKey,
  checkTelemetryPayload,
  telemetryDropCounts,
  telemetryEntryFields,
  TelemetryDestinationTestEventSchema,
  isTelemetryIngestEventName,
  findTelemetryEntry,
} from '../telemetry-registry.js';

/** The longest string a registry field may carry without a `length` exemption. */
const MAX_FREE_STRING_LEN = 64;

/** The only string formats a registry field may use: an id and a time, never an email or a URL. */
const ALLOWED_FORMATS = new Set(['uuid', 'date-time']);

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  prefixItems?: JsonSchema[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  enum?: unknown[];
  const?: unknown;
  pattern?: string;
  format?: string;
  maxLength?: number;
};

/** How the audit reports a string with no `max` of 64. */
const NO_MAX = 'a string with no max of 64 (a pattern is not a bound)';

/** Zod schema kinds that change a value instead of only checking it. */
const CHANGING_KINDS = new Set(['pipe', 'transform', 'catch', 'default', 'prefault']);

/**
 * Walk a schema's own definition and list every place it would change what it
 * parses (a transform, a pipe or preprocess, a catch, a default, a coercion),
 * so what a sender checked is exactly what it sends and the ingest forwards.
 */
function changingViolations(schema: z.ZodType, path = ''): string[] {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> & { type: string } } })
    ._zod.def;
  const here = path || '(root)';
  if (CHANGING_KINDS.has(def.type)) return [`${here}: changes its input (${def.type})`];
  if (def.coerce === true) return [`${here}: changes its input (coerce)`];
  const children: Array<[unknown, string]> = [];
  if (def.type === 'object') {
    for (const [key, child] of Object.entries(def.shape as Record<string, unknown>)) {
      children.push([child, path ? `${path}.${key}` : key]);
    }
  }
  if (def.type === 'array') children.push([def.element, `${path}[]`]);
  if (def.type === 'tuple') {
    (def.items as unknown[]).forEach((item, index) => children.push([item, `${path}[${index}]`]));
  }
  if (def.type === 'union')
    for (const option of def.options as unknown[]) children.push([option, path]);
  if (def.type === 'record') children.push([def.valueType, `${path}[]`]);
  if (def.type === 'intersection') children.push([def.left, path], [def.right, path]);
  if (def.innerType) children.push([def.innerType, path]);
  return children.flatMap(([child, childPath]) =>
    changingViolations(child as z.ZodType, childPath)
  );
}

/**
 * Walk one schema and list every rule it breaks: a part that changes its input,
 * an object that is not strict, a key that names content, a string with no
 * `max` of 64 (a pattern never counts as one) or a format other than an id or
 * a time, or a field that accepts anything. `exempt` maps a field path to
 * the rules it may break and why; `used` collects `path#rule` for each
 * exemption that was needed.
 */
function auditSchema(
  schema: z.ZodType,
  exempt: Readonly<Record<string, TelemetryFieldExemption>> = {},
  used: Set<string> = new Set()
): string[] {
  const violations: string[] = changingViolations(schema);
  const walk = (node: JsonSchema, path: string): void => {
    const branches = [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])];
    for (const branch of branches) walk(branch, path);
    if (branches.length > 0) return;
    if (node.const !== undefined || node.enum) return;
    switch (node.type) {
      case 'object':
        if (node.additionalProperties !== false) violations.push(`${path || '(root)'}: not strict`);
        for (const [key, child] of Object.entries(node.properties ?? {})) {
          const childPath = path ? `${path}.${key}` : key;
          if (isTelemetryContentKey(key)) {
            if (exempt[childPath]?.key) used.add(`${childPath}#key`);
            else violations.push(`${childPath}: names content`);
          }
          walk(child, childPath);
        }
        return;
      case 'array':
        for (const [index, item] of (node.prefixItems ?? []).entries())
          walk(item, `${path}[${index}]`);
        if (node.items) walk(node.items, `${path}[]`);
        else if (!node.prefixItems) violations.push(`${path}: an array of anything`);
        return;
      case 'string': {
        if (node.format !== undefined && !ALLOWED_FORMATS.has(node.format)) {
          violations.push(`${path}: format ${node.format} (only uuid or date-time)`);
        }
        if (node.maxLength !== undefined && node.maxLength <= MAX_FREE_STRING_LEN) return;
        if (exempt[path]?.length) used.add(`${path}#length`);
        else violations.push(`${path}: ${NO_MAX}`);
        return;
      }
      case 'number':
      case 'integer':
      case 'boolean':
      case 'null':
        return;
      default:
        violations.push(`${path}: accepts anything`);
    }
  };
  walk(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema, '');
  return violations;
}

describe('the telemetry registry', () => {
  it('lists each event once', () => {
    const names = TELEMETRY_REGISTRY.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
  });

  // The typed send check promises that a payload passing an entry is that
  // entry's wire type, which holds only while each name points at its schema.
  it('pairs each name with its own wire schema', () => {
    const expected: Record<TelemetryRegistryName, z.ZodType> = {
      heartbeat_sent: HeartbeatPayloadSchema,
      package_installed: InstallTelemetryEventSchema,
      app_started: TelemetryEventSchema.options[0],
      session_created: TelemetryEventSchema.options[1],
      first_run_completed: TelemetryEventSchema.options[2],
      instance_active: TelemetryEventSchema.options[3],
      workspace_snapshot: TelemetryEventSchema.options[4],
      app_updated: TelemetryEventSchema.options[5],
      onboarding_step_completed: TelemetryEventSchema.options[6],
      onboarding_completed: TelemetryEventSchema.options[7],
      telemetry_choice_made: TelemetryEventSchema.options[8],
      server_restarted: TelemetryEventSchema.options[9],
      agent_created: TelemetryEventSchema.options[10],
      agent_paused: TelemetryEventSchema.options[11],
      agent_approval_requested: TelemetryEventSchema.options[12],
      agent_approval_answered: TelemetryEventSchema.options[13],
      chat_opened: TelemetryEventSchema.options[14],
      room_created: TelemetryEventSchema.options[15],
      message_sent: TelemetryEventSchema.options[16],
      connection_granted: TelemetryEventSchema.options[17],
      connection_removed: TelemetryEventSchema.options[18],
      mcp_server_added: TelemetryEventSchema.options[19],
      extension_installed: TelemetryEventSchema.options[20],
      schedule_created: TelemetryEventSchema.options[21],
      schedule_run_completed: TelemetryEventSchema.options[22],
      agent_turn_completed: TelemetryEventSchema.options[23],
      $groupidentify: InstallGroupIdentifyEventSchema,
      $exception: ExceptionEventSchema,
      $ai_generation: AiGenerationEventSchema,
      $ai_trace: AiTraceEventSchema,
      $ai_span: AiSpanEventSchema,
      telemetry_destination_test: TelemetryDestinationTestEventSchema,
    };
    expect(TELEMETRY_REGISTRY.map((entry) => [entry.name, entry.schema])).toEqual(
      TELEMETRY_REGISTRY.map((entry) => [entry.name, expected[entry.name]])
    );
    for (const entry of TELEMETRY_REGISTRY) expect(entry.schema).toBe(expected[entry.name]);
  });

  // Every on/off switch under `telemetry` is a channel, except the two that
  // send nothing themselves: the answered-once flag and the account-link opt-in.
  it('names a channel for every telemetry switch in the config, and no other', () => {
    const switches = Object.entries(UserConfigSchema.shape.telemetry.unwrap().shape)
      .filter(([, field]) => (field as z.ZodDefault<z.ZodType>).unwrap() instanceof z.ZodBoolean)
      .map(([key]) => key)
      .filter((key) => key !== 'userHasDecided' && key !== 'linkAnalyticsToAccount');
    expect([...TELEMETRY_CHANNELS].sort()).toEqual(switches.sort());
  });

  it('registers every usage event the reporter can send', () => {
    const registered = new Set(TELEMETRY_REGISTRY.map((entry) => entry.name));
    for (const name of TELEMETRY_EVENT_NAMES) expect(registered).toContain(name);
  });

  it('names events object_verb in snake_case, apart from the PostHog $ events', () => {
    for (const { name } of TELEMETRY_REGISTRY) {
      expect(name).toMatch(/^(\$[a-z]+(_[a-z]+)*|[a-z]+(_[a-z]+)+)$/);
    }
  });

  it('gives every event an owner, a reason and a time, in one short line each', () => {
    for (const entry of TELEMETRY_REGISTRY) {
      for (const line of [entry.owner, entry.why, entry.when]) {
        expect(line.trim().length, entry.name).toBeGreaterThan(0);
        expect(line.length, entry.name).toBeLessThanOrEqual(100);
        expect(line, entry.name).not.toContain('\n');
      }
    }
  });

  it('wraps every event sent to the events ingest in the same envelope', () => {
    const envelope = Object.keys(TelemetryEnvelopeSchema.shape).sort();
    for (const entry of TELEMETRY_REGISTRY.filter((e) => 'event' in e.schema.shape)) {
      expect(Object.keys(entry.schema.shape).sort(), entry.name).toEqual(
        ['event', 'properties', ...envelope].sort()
      );
    }
  });

  it('lists the fields the page shows: properties for events, every key for flat payloads', () => {
    const fields = (name: string) =>
      telemetryEntryFields(TELEMETRY_REGISTRY.find((entry) => entry.name === name)!);
    expect(fields('app_started')).toEqual([
      'os',
      'runtimesConfigured',
      '$process_person_profile',
      '$groups',
    ]);
    expect(fields('heartbeat_sent')).toEqual(Object.keys(HEARTBEAT_PAYLOAD_EXAMPLE));
  });
});

describe('no content, ever: every registry schema', () => {
  it.each(TELEMETRY_REGISTRY.map((entry) => [entry.name, entry] as const))(
    '%s is strict, names no content and bounds every string',
    (name, entry) => {
      expect(auditSchema(entry.schema, TELEMETRY_FIELD_EXEMPTIONS[name])).toEqual([]);
    }
  );

  it('uses every exemption it grants, so a stale one cannot linger', () => {
    for (const [name, exempt] of Object.entries(TELEMETRY_FIELD_EXEMPTIONS)) {
      const entry = TELEMETRY_REGISTRY.find((e) => e.name === name);
      expect(entry, name).toBeDefined();
      const used = new Set<string>();
      auditSchema(entry!.schema, exempt, used);
      const granted = Object.entries(exempt ?? {}).flatMap(([path, kinds]) =>
        Object.keys(kinds).map((kind) => `${path}#${kind}`)
      );
      expect([...used].sort(), name).toEqual(granted.sort());
    }
  });

  it('refuses a new event that carries a prompt', () => {
    const made_up = z.strictObject({
      event: z.literal('prompt_sent'),
      properties: z.strictObject({ prompt: z.string() }),
    });
    expect(auditSchema(made_up)).toEqual([
      'properties.prompt: names content',
      `properties.prompt: ${NO_MAX}`,
    ]);
  });

  it('refuses an email and a URL, even with a max', () => {
    const made_up = z.strictObject({ reporter: z.email().max(64), origin: z.url().max(64) });
    expect(auditSchema(made_up)).toEqual([
      'reporter: format email (only uuid or date-time)',
      'origin: format uri (only uuid or date-time)',
    ]);
  });

  // A pattern only narrows a string's shape. Each of these looks bounded and is
  // not, so a string with a pattern and no max is refused.
  it.each([
    /.*/,
    /^a|b$/,
    /^[\s\S]{0,500}$/,
    /^(?:a|b|.{0,999})$/,
    /^(?:.{0,100}){0,100}$/,
    /^(?=.{0,2000}$).{0,2000}$/,
    /^[a-z0-9]{12}$/,
  ])('refuses a string held only by the pattern %s', (pattern) => {
    expect(auditSchema(z.strictObject({ tag: z.string().regex(pattern) }))).toEqual([
      `tag: ${NO_MAX}`,
    ]);
  });

  it('refuses a field that coerces, preprocesses or transforms what it is given', () => {
    const made_up = z.strictObject({
      coerced: z.coerce.string().max(10),
      preprocessed: z.preprocess((value) => String(value), z.string().max(10)),
      transformed: z
        .string()
        .max(10)
        .transform((value) => value.trim()),
    });
    expect(auditSchema(made_up)).toEqual([
      'coerced: changes its input (coerce)',
      'preprocessed: changes its input (pipe)',
      'transformed: changes its input (pipe)',
    ]);
  });

  it('waives only the rule an exemption names', () => {
    const made_up = z.strictObject({ filePath: z.string().max(500) });
    expect(auditSchema(made_up, { filePath: { key: 'a made-up reason' } })).toEqual([
      `filePath: ${NO_MAX}`,
    ]);
    expect(auditSchema(made_up, { filePath: { length: 'a made-up reason' } })).toEqual([
      'filePath: names content',
    ]);
  });

  it('walks a nullable field and the items of a tuple', () => {
    const made_up = z.strictObject({
      maybe: z.string().max(500).nullable(),
      pair: z.tuple([z.number(), z.string().max(500)]),
    });
    expect(auditSchema(made_up)).toEqual([`maybe: ${NO_MAX}`, `pair[1]: ${NO_MAX}`]);
  });

  it('refuses a loose object, an unbounded string and a field that takes anything', () => {
    const made_up = z.strictObject({
      details: z.object({ runtime: z.string().max(32) }),
      label: z.string().max(500),
      extra: z.unknown(),
    });
    expect(auditSchema(made_up)).toEqual([
      'details: not strict',
      `label: ${NO_MAX}`,
      'extra: accepts anything',
    ]);
  });

  it.each([
    'filePath',
    'agent_name',
    'roomName',
    'repoUrl',
    'cwd',
    'userEmail',
    'apiKey',
    '$ai_input',
    '$ai_input_tokens',
    '$ai_error',
    '$ai_input_state',
    'toolName',
    'stdout',
    'diffSummary',
  ])('treats %s as a content key', (key) => {
    expect(isTelemetryContentKey(key)).toBe(true);
  });

  it.each(['$ai_latency', 'runtimesConfigured', 'durationMs', 'instanceId', 'os'])(
    'does not treat %s as a content key',
    (key) => {
      expect(isTelemetryContentKey(key)).toBe(false);
    }
  );
});

describe('checkTelemetryPayload (the send-side check)', () => {
  it('passes the payloads the consent card shows', () => {
    expect(checkTelemetryPayload('heartbeat_sent', HEARTBEAT_PAYLOAD_EXAMPLE)).toEqual(
      HEARTBEAT_PAYLOAD_EXAMPLE
    );
    expect(checkTelemetryPayload('package_installed', INSTALL_PAYLOAD_EXAMPLE)).toEqual(
      INSTALL_PAYLOAD_EXAMPLE
    );
  });

  it('refuses and counts a payload with an extra key', () => {
    const before = telemetryDropCounts().heartbeat_sent ?? 0;
    const payload = { ...HEARTBEAT_PAYLOAD_EXAMPLE, cwd: '/Users/sam/projects' };
    expect(checkTelemetryPayload('heartbeat_sent', payload)).toBeNull();
    expect(telemetryDropCounts().heartbeat_sent).toBe(before + 1);
  });

  it('keeps the owner’s test event out of the ingest and off every consent channel', () => {
    expect(isTelemetryIngestEventName('telemetry_destination_test')).toBe(false);
    expect(findTelemetryEntry('telemetry_destination_test')?.channel).toBe('owner-test');
    expect(TELEMETRY_CHANNELS).not.toContain('owner-test');
  });

  it('refuses and counts a name the registry does not list', () => {
    const before = telemetryDropCounts().made_up_event ?? 0;
    const name = 'made_up_event' as TelemetryRegistryName;
    expect(checkTelemetryPayload(name, {})).toBeNull();
    expect(telemetryDropCounts().made_up_event).toBe(before + 1);
  });

  it('tells a sender where a payload failed, by field path and never by value', () => {
    const paths: string[][] = [];
    const payload = {
      ...HEARTBEAT_PAYLOAD_EXAMPLE,
      os: 'x'.repeat(65),
      cwd: '/Users/sam/projects',
    };
    checkTelemetryPayload('heartbeat_sent', payload, (p) => paths.push(p));
    expect(paths).toEqual([['os', 'cwd']]);
    expect(formatTelemetryDrop('heartbeat_sent', paths[0]!)).toBe(
      'dropped: heartbeat_sent, failed registry check at os, cwd'
    );
  });
});
