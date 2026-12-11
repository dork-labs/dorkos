/**
 * Where usage data goes, as the owner's own doors on `/api/telemetry-destinations` (DOR-5000).
 *
 * | Capability                              | Path                                              |
 * | --------------------------------------- | ------------------------------------------------- |
 * | `telemetry.list_destinations`           | `GET /api/telemetry-destinations`                 |
 * | `telemetry.add_destination`             | `POST /api/telemetry-destinations`                |
 * | `telemetry.update_destination`          | `PATCH /api/telemetry-destinations/{id}`          |
 * | `telemetry.remove_destination`          | `DELETE /api/telemetry-destinations/{id}`         |
 * | `telemetry.test_destination`            | `POST /api/telemetry-destinations/{id}/test-events` |
 * | `telemetry.set_built_in_destination`    | `PUT /api/telemetry-destinations/built-in`         |
 *
 * **Person-only, every door** (`audience: 'person'`, the person bar), with no
 * MCP surface and no permission area: no agent reads or changes where usage
 * data goes, and no answer enters an agent's context. A program holding a key
 * is refused too. Every door, the list included, also takes the front-door
 * bar (the owner, at this computer or over their own encrypted connection),
 * read from `context.request`, because a destination decides which credentials
 * DorkOS holds and where consented data leaves the machine, and a listed
 * address can carry a path only the owner should see.
 *
 * **What waits for "Confirm it's you"** (the front-door confirm-first hold,
 * when an owner exists): adding a destination, a change that sends more or
 * somewhere new (a new address, a new secret, turning one back on), and
 * turning dorkos.ai back on. Each is decided from what is stored, never from
 * the request. Removing, renaming and turning off run at once.
 *
 * No answer carries a secret: a destination is a view with `keySet` and its
 * header names. A hold binds each secret by name, never its value. The sheet
 * names a destination's format and host (the host in its target and notes,
 * which stay on the sheet), never a path, key or header value. The audit,
 * the sheet's sentence included, names the format and the destination's id
 * only, never an address, and every audit row here is the owner's alone
 * (`admins`).
 *
 * @module services/telemetry/sink/destination-capabilities
 */
import { z } from 'zod';
import type { HttpSurface } from '@dorkos/shared/capabilities';
import {
  TelemetryBuiltInInputSchema,
  TelemetryDestinationAddInputSchema,
  TelemetryDestinationIdInputSchema,
  TelemetryDestinationTestResultSchema,
  TelemetryDestinationUpdateInputSchema,
  TelemetryDestinationViewSchema,
  TelemetrySinkViewSchema,
  type StoredTelemetryDestination,
  type TelemetryDestinationTestResult,
} from '@dorkos/shared/telemetry-destinations';
import { isEnvFlagOn, isTelemetryDisabledByEnv } from '@dorkos/shared/telemetry-consent';

import {
  defineCapability,
  sealHeldState,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import { isEnvSinkSet } from './destinations.js';
import { addressOf, addressOfInput, type TelemetryDestinationStore } from './destination-store.js';
import { boundDestinationInput, builtInState } from './destination-holds.js';
import { DESTINATION_SENTENCES, destinationRefusal, storeRefusal } from './destination-refusals.js';
import type { DestinationTestLimiter } from './destination-test.js';
import type { TelemetryDispatchEnv } from './telemetry-dispatch.js';
import { telemetrySinkView } from './telemetry-sink-view.js';

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Present when boot built the destination store; gates the `telemetry` destination domain. */
    telemetryDestinationDeps?: TelemetryDestinationDeps;
  }
}

/** What the destination doors read and write. */
export interface TelemetryDestinationDeps {
  /** The owner's destinations. */
  readonly store: TelemetryDestinationStore;
  /** The kill switches, the sink variables and `OTEL_SDK_DISABLED`, as set now. */
  readonly readEnv: () => TelemetryDispatchEnv;
  /** Whether `DORKOS_TELEMETRY_DEFAULT=off` is in force. */
  readonly defaultOverride: () => boolean;
  /** Records one audit event in the request's scope: the person who made the change. */
  readonly audit: (input: RecordAuditInput) => void;
  /** Sends the test event to one stored destination. */
  readonly sendTest: (id: string) => Promise<TelemetryDestinationTestResult>;
  /** Holds the test rate. */
  readonly limiter: DestinationTestLimiter;
  /** The clock, in milliseconds. */
  readonly nowMs?: () => number;
}

/** What the person bar's refusals say on these doors. */
const PERSON_COPY = {
  code: 'person_only',
  subject: 'where usage data goes',
  agent: 'Agents can’t see or change where usage data goes. The owner sets it in Settings.',
} as const;

/** Why no agent reaches these, for the catalog. */
const PERSON_ONLY_NOTE = 'where a person’s usage data goes, and the keys for it; no agent sees it';

/** What the front-door bar names in its refusal. */
const SUBJECT = 'where usage data goes';

/** The step-up kind the sheet and the record name. */
const KIND = 'telemetry-destination.change';

/** The person-only door every destination capability takes. */
function door(
  method: HttpSurface['method'],
  path: string,
  extra: Partial<HttpSurface> = {}
): HttpSurface {
  return {
    method,
    path,
    stability: 'preview',
    audience: 'person',
    callerBar: 'person',
    personCopy: PERSON_COPY,
    noStore: true,
    ...extra,
  };
}

/** The deps, or a wiring bug caught at boot by `assertDeps`. */
function depsOf(deps: CapabilityDeps): TelemetryDestinationDeps {
  if (!deps.telemetryDestinationDeps) {
    throw new Error('Telemetry destination capability invoked without its deps.');
  }
  return deps.telemetryDestinationDeps;
}

/** The person, never a key or an agent. */
function requirePerson(context: CapabilityHandlerContext): void {
  if (context.personBar?.caller !== 'person') {
    throw destinationRefusal('TELEMETRY_DESTINATION_PERSON_ONLY', DESTINATION_SENTENCES.personOnly);
  }
}

/** The owner, at this computer: every door, the list included. */
function requireFrontDoor(context: CapabilityHandlerContext): void {
  requirePerson(context);
  if (context.request?.frontDoorOwner) return;
  throw destinationRefusal(
    'TELEMETRY_DESTINATION_FRONT_DOOR',
    context.request?.frontDoorElsewhere
      ? DESTINATION_SENTENCES.elsewhere
      : DESTINATION_SENTENCES.notTheOwner
  );
}

/** A stored destination, or the not-found refusal. */
function storedOrRefuse(store: TelemetryDestinationStore, id: string): StoredTelemetryDestination {
  const stored = store.get(id);
  if (!stored) {
    throw destinationRefusal('TELEMETRY_DESTINATION_NOT_FOUND', DESTINATION_SENTENCES.notFound);
  }
  return stored;
}

/** A destination's host, for the sheet only: never a path, key or header. */
function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return 'an address';
  }
}

/** How a format reads on the sheet. */
const FORMAT_WORDS: Record<StoredTelemetryDestination['format'], string> = {
  dorkos: 'a DorkOS-format ingest',
  posthog: 'a PostHog project',
  otlp: 'an OTLP logs endpoint',
};

/** Run a store change, turning its refusals into the doors' refusals. */
async function storeChange<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (err) {
    storeRefusal(err);
  }
}

/** `telemetry.list_destinations`: where usage data goes, and what decides it. */
export const listDestinationsCapability = defineCapability({
  id: 'telemetry.list_destinations',
  title: 'See where usage data goes',
  description:
    'Where consented usage data goes on this server: the built-in destination and what sets it, ' +
    'the kill switch, the default override and the owner’s own destinations. Never a key or a ' +
    'header value. Only the owner, at this computer.',
  tier: 'observe',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: z.object({}),
  output: TelemetrySinkViewSchema,
  surfaces: { http: door('get', '/api/telemetry-destinations') },
  invoke: async (deps, _input, context) => {
    requireFrontDoor(context);
    const { store, readEnv, defaultOverride } = depsOf(deps);
    return telemetrySinkView(readEnv(), store, defaultOverride());
  },
});

/** `telemetry.add_destination`: add a destination, once the owner confirms. */
export const addDestinationCapability = defineCapability({
  id: 'telemetry.add_destination',
  title: 'Add a place usage data goes',
  description:
    'Add a DorkOS-format ingest, a PostHog project or an OTLP logs endpoint that receives ' +
    'consented usage data, with any key it needs. Held until the owner confirms it’s them, at ' +
    'this computer. Keys never come back out.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  confirmFirst: {
    bar: 'front-door',
    kind: KIND,
    subject: SUBJECT,
    sheet: (deps, input) => {
      const { store } = depsOf(deps);
      try {
        store.refuse(input);
      } catch (err) {
        storeRefusal(err);
      }
      const host = hostOf(addressOfInput(input));
      return {
        target: host,
        reason: `Send usage data to ${FORMAT_WORDS[input.format]}.`,
        notes: [`Format: ${input.format}`, `Host: ${host}`],
        bound: boundDestinationInput(input),
      };
    },
  },
  input: TelemetryDestinationAddInputSchema,
  output: TelemetryDestinationViewSchema,
  surfaces: { http: door('post', '/api/telemetry-destinations', { success: 201 }) },
  invoke: async (deps, input, context) => {
    requireFrontDoor(context);
    const { store, audit } = depsOf(deps);
    const view = await storeChange(() => store.add(input));
    audit({
      action: 'telemetry-destination.added',
      operation: 'create',
      target: { type: 'telemetry-destination', id: view.id, name: input.format },
      outcome: 'ok',
      visibility: 'admins',
      summary: `Added ${FORMAT_WORDS[input.format]} for usage data`,
    });
    return view;
  },
});

/** `telemetry.update_destination`: rename, turn on or off, or change where it sends. */
export const updateDestinationCapability = defineCapability({
  id: 'telemetry.update_destination',
  title: 'Change a place usage data goes',
  description:
    'Rename a destination, turn it on or off, or change its address or keys. A change that sends ' +
    'more or somewhere new is held until the owner confirms it’s them; renaming and turning off ' +
    'run at once. Its format stays.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  confirmFirst: {
    bar: 'front-door',
    kind: KIND,
    subject: SUBJECT,
    // Decided from what is stored, never from the request.
    when: (input, deps) => depsOf(deps).store.widens(input),
    sheet: (deps, input) => {
      const { store } = depsOf(deps);
      try {
        store.refuse(input);
      } catch (err) {
        storeRefusal(err);
      }
      const stored = store.get(input.id)!;
      const host = hostOf(input.url ?? input.host ?? input.endpoint ?? addressOf(stored));
      return {
        target: host,
        reason: `Change ${FORMAT_WORDS[stored.format]} that receives usage data.`,
        notes: [`Format: ${stored.format}`, `Host: ${host}`],
        bound: boundDestinationInput(input),
        heldState: store.fingerprint(input.id),
      };
    },
  },
  input: TelemetryDestinationUpdateInputSchema,
  output: TelemetryDestinationViewSchema,
  surfaces: { http: door('patch', '/api/telemetry-destinations/{id}') },
  invoke: async (deps, input, context) => {
    requireFrontDoor(context);
    const { store, audit } = depsOf(deps);
    const before = storedOrRefuse(store, input.id);
    if (store.widens(input)) {
      if (
        context.heldState === undefined ||
        sealHeldState(store.fingerprint(input.id)) !== context.heldState
      ) {
        throw destinationRefusal('TELEMETRY_DESTINATION_CHANGED', DESTINATION_SENTENCES.changed);
      }
    }
    const view = await storeChange(() => store.update(input));
    audit({
      action: 'telemetry-destination.changed',
      operation: 'modify',
      target: { type: 'telemetry-destination', id: view.id, name: before.format },
      outcome: 'ok',
      visibility: 'admins',
      summary: `Changed ${FORMAT_WORDS[before.format]} for usage data`,
    });
    return view;
  },
});

/** `telemetry.remove_destination`: remove a destination and every key it holds. */
export const removeDestinationCapability = defineCapability({
  id: 'telemetry.remove_destination',
  title: 'Remove a place usage data goes',
  description:
    'Remove a destination and delete every key saved for it. Nothing more is sent there.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: TelemetryDestinationIdInputSchema,
  // Nothing: the route answers 204 with no body.
  output: z.unknown(),
  surfaces: { http: door('delete', '/api/telemetry-destinations/{id}', { success: 204 }) },
  invoke: async (deps, { id }, context) => {
    requireFrontDoor(context);
    const { store, audit } = depsOf(deps);
    const removed = await storeChange(() => store.remove(id));
    audit({
      action: 'telemetry-destination.removed',
      operation: 'remove',
      target: { type: 'telemetry-destination', id, name: removed.format },
      outcome: 'ok',
      visibility: 'admins',
      summary: `Removed ${FORMAT_WORDS[removed.format]} for usage data`,
    });
  },
});

/** `telemetry.test_destination`: send one test event to one saved destination. */
export const testDestinationCapability = defineCapability({
  id: 'telemetry.test_destination',
  title: 'Test a place usage data goes',
  description:
    'Send one test event, with no data in it, to one saved destination and say whether it ' +
    'arrived: the status and the time it took, never what the destination answered. Refused ' +
    'while telemetry is turned off on this computer; one test per destination every 5 seconds.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: TelemetryDestinationIdInputSchema,
  output: TelemetryDestinationTestResultSchema,
  surfaces: { http: door('post', '/api/telemetry-destinations/{id}/test-events') },
  invoke: async (deps, { id }, context) => {
    requireFrontDoor(context);
    const { store, readEnv, sendTest, limiter, nowMs } = depsOf(deps);
    const stored = storedOrRefuse(store, id);
    const environment = readEnv();
    if (isTelemetryDisabledByEnv(environment)) {
      throw destinationRefusal('TELEMETRY_DESTINATION_OFF', DESTINATION_SENTENCES.off);
    }
    if (stored.format === 'otlp' && isEnvFlagOn(environment.OTEL_SDK_DISABLED)) {
      throw destinationRefusal('TELEMETRY_DESTINATION_OFF', DESTINATION_SENTENCES.otlpOff);
    }
    if (!limiter.allow(id, (nowMs ?? Date.now)())) {
      throw destinationRefusal(
        'TELEMETRY_DESTINATION_RATE_LIMITED',
        DESTINATION_SENTENCES.rateLimited
      );
    }
    return sendTest(id);
  },
});

/** `telemetry.set_built_in_destination`: whether dorkos.ai stays a destination. */
export const setBuiltInDestinationCapability = defineCapability({
  id: 'telemetry.set_built_in_destination',
  title: 'Choose whether usage data also goes to dorkos.ai',
  description:
    'Whether consented usage data also goes to dorkos.ai beside the owner’s own destinations. ' +
    'Turning it back on is held until the owner confirms it’s them. Refused while ' +
    'DORKOS_TELEMETRY_SINK on this computer decides it.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  confirmFirst: {
    bar: 'front-door',
    kind: KIND,
    subject: SUBJECT,
    when: (input, deps) => input.alsoSendToDorkos && !depsOf(deps).store.alsoSendToDorkos(),
    sheet: (deps) => {
      if (isEnvSinkSet(depsOf(deps).readEnv())) {
        throw destinationRefusal(
          'TELEMETRY_DESTINATION_ENV_LOCKED',
          DESTINATION_SENTENCES.envLocked
        );
      }
      return {
        target: 'dorkos.ai',
        reason: 'Send consented usage data to dorkos.ai again.',
        bound: { alsoSendToDorkos: true },
        heldState: builtInState(depsOf(deps).store),
      };
    },
  },
  input: TelemetryBuiltInInputSchema,
  output: TelemetrySinkViewSchema,
  surfaces: { http: door('put', '/api/telemetry-destinations/built-in') },
  invoke: async (deps, input, context) => {
    requireFrontDoor(context);
    const { store, readEnv, defaultOverride, audit } = depsOf(deps);
    if (isEnvSinkSet(readEnv())) {
      throw destinationRefusal('TELEMETRY_DESTINATION_ENV_LOCKED', DESTINATION_SENTENCES.envLocked);
    }
    const before = store.alsoSendToDorkos();
    // Turning it back on runs only as the hold the owner confirmed, against the state it was asked in.
    if (
      input.alsoSendToDorkos &&
      !before &&
      (context.heldState === undefined || sealHeldState(builtInState(store)) !== context.heldState)
    ) {
      throw destinationRefusal('TELEMETRY_DESTINATION_CHANGED', DESTINATION_SENTENCES.changed);
    }
    store.setAlsoSendToDorkos(input.alsoSendToDorkos);
    audit({
      action: 'telemetry-destination.built-in',
      operation: 'modify',
      target: { type: 'telemetry-destination', id: 'dorkos', name: 'dorkos.ai' },
      outcome: 'ok',
      visibility: 'admins',
      change: [{ field: 'alsoSendToDorkos', before, after: input.alsoSendToDorkos }],
      summary: input.alsoSendToDorkos
        ? 'Usage data goes to dorkos.ai again'
        : 'Usage data no longer goes to dorkos.ai',
    });
    return telemetrySinkView(readEnv(), store, defaultOverride());
  },
});

/** The destination doors. */
export const telemetryDestinationDomain: CapabilityDomain = {
  name: 'telemetry',
  assertDeps: depsOf,
  capabilities: [
    listDestinationsCapability,
    addDestinationCapability,
    updateDestinationCapability,
    removeDestinationCapability,
    testDestinationCapability,
    setBuiltInDestinationCapability,
  ],
};
