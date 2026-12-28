/**
 * The turn port's contract is plain data, and its run-record vocabulary says
 * what the spec says (`specs/turns-survive-restarts` §3.2, §4.3).
 *
 * Every exported schema is found by reading the module itself, never from a
 * list kept here, so a schema added later without a sample fails the
 * round-trip case rather than being skipped by it.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as port from '../turn-port.js';
import {
  StartTurnInputSchema,
  TURN_ORIGIN_KINDS,
  TurnStartRequestSchema,
  runReference,
  wireOriginOf,
  type TurnOrigin,
  type WireOrigin,
} from '../turn-port.js';
import { SESSION_RELAY_MAX_MESSAGE_LENGTH } from '../session-relay.js';
import type { JsonValue } from '../bounded-json.js';
import { CanvasChannelJsonValueSchema } from '../canvas-channel-schemas.js';
import {
  AGENT,
  EARLIER_RUN,
  FULL_INPUT,
  FULL_REQUEST,
  ROOM_TURN,
  RUN,
  SESSION,
} from './turn-port-samples.fixture.js';

/** Every origin, with the word it travels as on the agent-computer wire. */
const ORIGINS: ReadonlyArray<readonly [TurnOrigin, WireOrigin]> = [
  [{ kind: 'interactive' }, 'chat'],
  [{ kind: 'session-relay' }, 'chat'],
  [{ kind: 'room', externalAuthor: false }, 'room'],
  [{ kind: 'room', externalAuthor: true }, 'room'],
  [{ kind: 'schedule' }, 'task'],
  [{ kind: 'relay-binding' }, 'chat'],
  [{ kind: 'agent-dm' }, 'chat'],
  [{ kind: 'outside-sender' }, 'chat'],
  [{ kind: 'connector-event' }, 'chat'],
  [{ kind: 'agent-launch' }, 'chat'],
  [{ kind: 'agent-launch', launchedBy: AGENT }, 'chat'],
  [{ kind: 'extension-start' }, 'chat'],
  [{ kind: 'extension-message' }, 'chat'],
  [{ kind: 'chat-message' }, 'chat'],
  [{ kind: 'account-handoff' }, 'chat'],
  [{ kind: 'account-resume' }, 'chat'],
  [{ kind: 'resume' }, 'chat'],
  [{ kind: 'heartbeat' }, 'beat'],
  [{ kind: 'watcher-wake' }, 'chat'],
  [{ kind: 'refused-schedule' }, 'chat'],
  [{ kind: 'direct-send', caller: 'program', wordsTrusted: false, marked: false }, 'chat'],
  [{ kind: 'test-harness' }, 'chat'],
];

/** The least a start can carry. */
const MINIMAL_INPUT = {
  sessionId: SESSION,
  agentId: AGENT,
  cwd: '/tmp/project',
  content: 'Hello',
  origin: { kind: 'interactive' },
  tier: 'owner',
} as const;

/** A sample for every enum: each of its values. */
function enumValues(schema: z.ZodType): unknown[] {
  return (schema as unknown as { options: unknown[] }).options;
}

/**
 * Samples for every exported schema, keyed by export name. The round-trip case
 * fails for any exported schema missing here.
 */
const SAMPLES: Record<string, readonly unknown[]> = {
  TurnOriginSchema: ORIGINS.map(([origin]) => origin),
  RunIdSchema: [RUN],
  TeammateOriginSchema: [{ roomId: 'room-alder', authorId: 'agent-birch' }],
  TurnPermissionCeilingSchema: [
    'runtime-default',
    { asks: 'when-risky', reach: 'workspace' },
    [{ asks: 'always', reach: 'read' }, 'runtime-default'],
  ],
  TurnPreparationSchema: [FULL_INPUT.prepare],
  RoomTurnSchema: [ROOM_TURN],
  StartTurnFieldsSchema: [MINIMAL_INPUT],
  StartTurnInputSchema: [
    MINIMAL_INPUT,
    {
      ...FULL_INPUT,
      notAfter: 1_764_000_000_000,
      accountHint: 'account-1',
      endIfBusy: true,
      sourceRef: 'extension-send:3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c',
      startKey: 'wake:signin:flow-1',
    },
  ],
  RunStatusSchema: enumValues(port.RunStatusSchema),
  WakeSourceKindSchema: enumValues(port.WakeSourceKindSchema),
  WakeRequestSchema: [
    {
      sourceKind: 'approval',
      eventId: '01KXQ3P7ADJY9DSXMZW1XGWCV4',
      start: {
        ...MINIMAL_INPUT,
        origin: { kind: 'resume' },
        continuationHold: true,
        permissionCeiling: 'runtime-default',
        approvalVerdict: {
          approvalId: '01KXQ3P7ADJY9DSXMZW1XGWCV4',
          capabilityTitle: 'Unregister an agent',
          outcome: 'denied',
          endedAt: '2026-11-28T09:00:00.000Z',
          denyReason: 'not now',
        },
      },
      onlyIfChatExists: { cwd: '/agents/scout' },
    },
    {
      sourceKind: 'ui-action',
      eventId: 'click-7f3a',
      start: { ...MINIMAL_INPUT, notAfter: 1_764_000_300_000 },
    },
  ],
  StartTurnResultSchema: [{ runId: RUN, status: 'queued', queuePosition: 1 }],
  TurnStartRequestSchema: [
    { ...MINIMAL_INPUT, runId: RUN, attempt: 1, wireOrigin: 'chat' },
    FULL_REQUEST,
  ],
  RefusalReasonSchema: enumValues(port.RefusalReasonSchema),
  TurnStartAnswerSchema: [{ accepted: true }, { refused: 'already_held' }],
  RunEndingSchema: enumValues(port.RunEndingSchema),
  AttemptReasonSchema: enumValues(port.AttemptReasonSchema),
  WaitReasonSchema: enumValues(port.WaitReasonSchema),
  RunFactSchema: [
    { kind: 'accepted', runId: RUN },
    { kind: 'accepted', runId: RUN, joinedRunId: EARLIER_RUN },
    {
      kind: 'started',
      runId: RUN,
      sessionId: SESSION,
      openedBy: 'caller',
      runtime: 'claude-code',
      runtimeTurnRef: 42,
    },
    {
      kind: 'bound',
      sessionId: SESSION,
      agentId: AGENT,
      turnBindingId: '7f0c2a52-6b1e-4d3a-9a51-2f4d1c0b9e11',
      openedAt: 1_764_547_200_000,
    },
    {
      kind: 'started',
      runId: RUN,
      sessionId: SESSION,
      openedBy: 'runtime',
      agentId: AGENT,
      runtime: 'claude-code',
      runtimeTurnRef: 7,
    },
    { kind: 'delivered', runId: RUN },
    { kind: 'waiting_on_person', runId: RUN },
    { kind: 'resumed_from_person', runId: RUN },
    {
      kind: 'background_work',
      runId: RUN,
      work: [
        { kind: 'bash', label: 'pnpm dev' },
        { kind: 'agent', label: 'Review the diff' },
      ],
    },
    { kind: 'ended', runId: RUN, ending: 'completed' },
    {
      kind: 'ended',
      runId: RUN,
      ending: 'stopped',
      receipt: { outcome: 'acked', runtime: 'claude-code' },
      stoppedBy: 'dork:person:person-1',
    },
    {
      kind: 'ended',
      runId: RUN,
      ending: 'stopped',
      receipt: { outcome: 'unconfirmed', reason: 'ack-timeout', runtime: 'claude-code' },
      interrupted: true,
    },
    {
      kind: 'ended',
      runId: RUN,
      ending: 'completed',
      stopRequest: { by: 'dork:person:person-1', outcome: 'unconfirmed' },
    },
    { kind: 'ended', runId: RUN, ending: 'refused', refusal: 'The model is not available.' },
    {
      kind: 'usage',
      runId: RUN,
      runtime: 'claude-code',
      model: 'claude-opus-5-5[1m]',
      inputTokens: 1_200,
      outputTokens: 340,
      cacheReadTokens: 45_000,
      cacheCreationTokens: 800,
      costUsd: 0.0425,
      durationMs: 12_345,
      toolCalls: 3,
      toolCallsByKind: { read: 2, dorkos: 1 },
    },
    {
      kind: 'usage',
      runId: RUN,
      runtime: 'codex',
      durationMs: 5,
      toolCalls: 0,
      toolCallsByKind: {},
    },
  ],
  UsageRunFactSchema: [
    {
      kind: 'usage',
      runId: RUN,
      runtime: 'doe',
      durationMs: 5,
      toolCalls: 1,
      toolCallsByKind: { web: 1 },
    },
  ],
  TurnUsageModelSchema: ['anthropic/claude-sonnet-4', 'gpt-5.1-codex'],
  TurnToolKindCountsSchema: [{}, { shell: 2, mcp: 1 }],
  TurnUsageGroupingSchema: ['agent', 'chat', 'model', 'runtime', 'day'],
  TurnUsageGroupSchema: [
    {
      key: null,
      name: null,
      removed: false,
      agentName: null,
      startedAt: null,
      turns: 1,
      unpricedTurns: 1,
      inputTokens: 0,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
      durationMs: 40,
      toolCalls: 0,
    },
  ],
  TurnUsageReportSchema: [
    {
      groupBy: 'day',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-12-01T00:00:00.000Z',
      groups: [],
      nextCursor: null,
      since: '2026-10-01T00:00:00.000Z',
    },
  ],
};

/** Every Zod schema the module exports, by export name. */
const EXPORTED_SCHEMAS: ReadonlyArray<readonly [string, z.ZodType]> = Object.entries(
  port as Record<string, unknown>
).flatMap(([name, value]) => (value instanceof z.ZodType ? [[name, value] as const] : []));

describe('every exported schema is plain data', () => {
  it('finds the schemas the spec names', () => {
    expect(EXPORTED_SCHEMAS.map(([name]) => name).sort()).toEqual(Object.keys(SAMPLES).sort());
  });

  it.each(EXPORTED_SCHEMAS)('%s round-trips through JSON', (name, schema) => {
    const samples = SAMPLES[name] ?? [];
    expect(samples.length).toBeGreaterThan(0);
    for (const sample of samples) {
      // Parsing changes nothing (no transform, no default), and a value that
      // went through JSON parses back to the same value.
      expect(schema.parse(sample)).toEqual(sample);
      expect(schema.parse(JSON.parse(JSON.stringify(sample)))).toEqual(sample);
    }
  });

  it.each(EXPORTED_SCHEMAS)('%s can hold nothing but JSON values', (name, schema) => {
    const { visited, refused } = walkSchema(schema, name);
    expect(refused).toEqual([]);
    expect(visited.length).toBeGreaterThan(0);
  });

  it('walks into nested members, not just the top', () => {
    const { visited } = walkSchema(StartTurnInputSchema, 'input');
    expect(visited).toEqual(
      expect.arrayContaining([
        'input.content',
        'input.additionalDirectories[].path',
        'input.permissionCeiling|0|0.teammate[].roomId',
      ])
    );
  });

  it('the walker refuses functions, class instances and other non-JSON members', () => {
    const cases: ReadonlyArray<readonly [string, z.ZodType]> = [
      ['function', z.strictObject({ onSettled: z.function() })],
      ['instance', z.strictObject({ signal: z.instanceof(AbortController) })],
      ['date', z.strictObject({ at: z.date() })],
      ['map', z.strictObject({ held: z.map(z.string(), z.string()) })],
      ['any', z.strictObject({ value: z.any() })],
      ['transform', z.strictObject({ n: z.string().transform(Number) })],
      ['loose object', z.object({ a: z.string() })],
    ];
    for (const [label, schema] of cases) {
      expect(walkSchema(schema, label).refused, label).not.toEqual([]);
    }
  });

  it('a callback beside the data is refused, not dropped', () => {
    const withCallback = { ...MINIMAL_INPUT, onSettled: () => undefined };
    expect(StartTurnInputSchema.safeParse(withCallback).success).toBe(false);
    expect(
      TurnStartRequestSchema.safeParse({
        ...MINIMAL_INPUT,
        runId: RUN,
        attempt: 1,
        wireOrigin: 'chat',
        privateDispatchSignal: new AbortController().signal,
      }).success
    ).toBe(false);
  });
});

/**
 * Whether a type, all the way down, is JSON values only (strings, numbers, booleans, null,
 * arrays, objects). A function anywhere in it, or a class instance, makes it false.
 */
type PlainLeaf = string | number | boolean | null | undefined;
// A JSON value (a page event's payload, T11b) is plain by its own type; checked
// first, so its recursion is never walked.
type IsPlain<T> = [T] extends [JsonValue]
  ? true
  : T extends PlainLeaf
    ? true
    : T extends (...args: never[]) => unknown
      ? false
      : T extends readonly (infer E)[]
        ? IsPlain<E>
        : T extends object
          ? false extends { [K in keyof T]-?: IsPlain<T[K]> }[keyof T]
            ? false
            : true
          : false;
type AllPlain<T> = [IsPlain<T>] extends [true] ? true : false;
type Holds<T extends true> = T;
type Refuses<T extends false> = T;

/** What every exported schema parses to, read off the module (so a new export is checked too). */
type PortOutputs = {
  [K in keyof typeof port]: (typeof port)[K] extends z.ZodType ? z.output<(typeof port)[K]> : never;
}[keyof typeof port];

/**
 * Checked by `tsc` (this package's typecheck covers its tests): every schema's
 * output type and the origin union hold plain data, and the check itself can
 * fail on a function, a live handle and a class instance.
 */
export type PlainDataProof = [
  // An empty union would pass the next line vacuously, so first prove it is not.
  Holds<[PortOutputs] extends [never] ? false : true>,
  Holds<AllPlain<PortOutputs>>,
  Holds<AllPlain<TurnOrigin>>,
  Refuses<AllPlain<{ onSettled: () => void }>>,
  Refuses<AllPlain<{ signal: AbortSignal }>>,
  Refuses<AllPlain<{ at: Date }>>,
  Refuses<AllPlain<{ nested: { list: readonly (() => void)[] } }>>,
];

describe('origins', () => {
  it('names every kind, and the samples cover each', () => {
    expect([...new Set(ORIGINS.map(([origin]) => origin.kind))].sort()).toEqual(
      [...TURN_ORIGIN_KINDS].sort()
    );
  });

  it.each(ORIGINS)('%o travels as %s', (origin, wire) => {
    expect(wireOriginOf(origin)).toBe(wire);
  });
});

describe('a start request', () => {
  const FIRST = { ...MINIMAL_INPUT, runId: RUN, attempt: 1, wireOrigin: 'chat' } as const;

  it('refuses a wire origin that is not its origin', () => {
    expect(TurnStartRequestSchema.safeParse({ ...FIRST, wireOrigin: 'room' }).success).toBe(false);
  });

  it('names the run it continues exactly when it is a later attempt', () => {
    expect(
      TurnStartRequestSchema.safeParse({ ...FIRST, continuesRunId: EARLIER_RUN }).success
    ).toBe(false);
    expect(TurnStartRequestSchema.safeParse({ ...FIRST, attempt: 2 }).success).toBe(false);
    expect(
      TurnStartRequestSchema.safeParse({ ...FIRST, attempt: 2, continuesRunId: EARLIER_RUN })
        .success
    ).toBe(true);
  });

  it('refuses words over the cap at start, naming the cap', () => {
    const tooLong = { ...MINIMAL_INPUT, content: 'x'.repeat(SESSION_RELAY_MAX_MESSAGE_LENGTH + 1) };
    const result = StartTurnInputSchema.safeParse(tooLong);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain(String(SESSION_RELAY_MAX_MESSAGE_LENGTH));
    expect(
      StartTurnInputSchema.safeParse({
        ...MINIMAL_INPUT,
        content: 'x'.repeat(SESSION_RELAY_MAX_MESSAGE_LENGTH),
      }).success
    ).toBe(true);
  });

  it('takes a chat with no Mesh agent, but never an agent id that is not one', () => {
    const { agentId: _agentId, ...noAgent } = MINIMAL_INPUT;
    expect(StartTurnInputSchema.safeParse(noAgent).success).toBe(true);
    expect(
      StartTurnInputSchema.safeParse({ ...MINIMAL_INPUT, agentId: 'not-a-ulid' }).success
    ).toBe(false);
  });

  it('takes only a dork: reference as originRef', () => {
    expect(StartTurnInputSchema.safeParse({ ...MINIMAL_INPUT, originRef: 'room-1' }).success).toBe(
      false
    );
    expect(
      StartTurnInputSchema.safeParse({ ...MINIMAL_INPUT, originRef: 'dork:nope:room-1' }).success
    ).toBe(false);
  });

  it('names where the words wait by <kind>:<id>, and who asked by a dork: reference (T6)', () => {
    // Purpose: fails if a caller could put a free-form source on the record, or no asker at all.
    const parse = (extra: Record<string, unknown>) =>
      StartTurnInputSchema.safeParse({ ...MINIMAL_INPUT, ...extra }).success;
    expect(parse({ askedByRef: 'dork:chat:3f1c2b7a' })).toBe(true);
    expect(parse({ sourceRef: 'extension-send:row-1' })).toBe(true);
    expect(parse({ sourceRef: 'row-1' })).toBe(false);
    expect(parse({ sourceRef: 'Extension:row 1' })).toBe(false);
  });
});

describe('runReference', () => {
  it('spells a run as dork:turn:<id>', () => {
    expect(runReference(RUN)).toBe(`dork:turn:${RUN}`);
  });
});

/**
 * Walk a schema's definition and list every member that could hold something
 * other than a JSON value, with its path. Objects must be strict, so an extra
 * key is refused rather than silently dropped.
 */
function walkSchema(root: z.ZodType, rootPath: string): { visited: string[]; refused: string[] } {
  const visited: string[] = [];
  const refused: string[] = [];
  const walk = (schema: z.ZodType, path: string): void => {
    visited.push(path);
    // The shared bounded JSON value (a page event's payload) holds JSON values only.
    if (schema === CanvasChannelJsonValueSchema) return;
    const def = schema._zod.def as unknown as Record<string, unknown> & { type: string };
    switch (def.type) {
      case 'string':
      case 'number':
      case 'boolean':
      case 'null':
      case 'enum':
        return;
      case 'literal': {
        const values = def.values as unknown[];
        for (const value of values) {
          if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) {
            refused.push(`${path}: literal ${String(value)}`);
          }
        }
        return;
      }
      case 'optional':
      case 'nullable':
      case 'readonly':
        return walk(def.innerType as z.ZodType, path);
      case 'array':
        return walk(def.element as z.ZodType, `${path}[]`);
      case 'union':
        (def.options as z.ZodType[]).forEach((option, index) => walk(option, `${path}|${index}`));
        return;
      case 'object': {
        const catchall = def.catchall as z.ZodType | undefined;
        if (catchall?._zod.def.type !== 'never') refused.push(`${path}: not strict`);
        for (const [key, value] of Object.entries(def.shape as Record<string, z.ZodType>)) {
          walk(value, `${path}.${key}`);
        }
        return;
      }
      default:
        refused.push(`${path}: ${def.type}`);
    }
  };
  walk(root, rootPath);
  return { visited, refused };
}
