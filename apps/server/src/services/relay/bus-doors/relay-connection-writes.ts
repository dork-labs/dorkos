/**
 * Testing, adding and saving a chat connection, and confirming its settings, as the capability
 * mount serves them (DOR-4978, once hand routes):
 *
 * | Capability                             | Path                                                  |
 * | -------------------------------------- | ----------------------------------------------------- |
 * | `relay.test_connection`                | `POST /api/relay/adapters/config-tests`               |
 * | `relay.add_connection`                 | `POST /api/relay/adapters`                            |
 * | `relay.save_connection`                | `PATCH /api/relay/adapters/{id}/config`               |
 * | `relay.confirm_connection_settings`    | `POST /api/relay/adapters/{id}/confirm-references`    |
 * | `relay.unconfirm_connection_settings`  | `DELETE /api/relay/adapters/{id}/confirm-references`  |
 *
 * **Test, add and save** answer anyone who could call them before: an agent, a key and the
 * person. Only the owner's own call is held for "Confirm it's you" (DOR-3234, DOR-4355,
 * DOR-5616), when it hands a connection a person's `env:`/`keychain:` setting, types a key it
 * keeps, adds someone who may reach your agents, opens its DMs or widens its group replies.
 * Whether a call is the owner's is the account owner bar's answer (`request.accountOwner`), read
 * on every call as the hand routes read it. The hold picks its step-up kind per call from a
 * closed set, and runs behind no caller bar: the confirm must still come from the owner
 * (`http.stepUp.recheck`), or it answers the hand commits' `403`. An agent's addition to a saved
 * connection goes on the owner's card (`routes/relay-adapter-setting-routes.ts`, the mount's card
 * port), as before.
 *
 * **Confirming the settings** is the owner's alone (`account-owner` bar): held once an owner
 * exists, and with no owner yet only the person at this computer, with no sheet
 * (`request.personAtThisComputer`). Taking it back only narrows and asks for nothing.
 *
 * What each call does, and every sentence it refuses with, is the hand routes' own code, handed
 * over at boot as {@link ConnectionWritePort}. A device on your network is refused before any of
 * these, by the central network list, as before. No MCP surface: agents keep their own tools.
 *
 * @module services/relay/bus-doors/relay-connection-writes
 */
import { z } from 'zod';
import {
  AdapterConfigUpdateSchema,
  AdapterCreateRequestSchema,
  AdapterTestRequestSchema,
} from '@dorkos/shared/relay-schemas';
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';

import {
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type {
  HoldCall,
  StepUpStatement,
} from '../../core/capabilities/declarations/step-up-hold.js';
import type { AgentIdentity } from '../../core/agent-identity/agent-identity-service.js';
import type { CapabilityRequestFacts } from '../../core/capabilities/context/request-facts.js';
import { refuseRelay } from './relay-bus-deps.js';
import { CONNECTION_WRITE_SENTENCES as S } from './relay-connection-write-words.js';

/** One test, add or save, as the port runs it. */
export type ConnectionSettingCall =
  | { readonly op: 'test'; readonly type: string; readonly config: Record<string, unknown> }
  | {
      readonly op: 'add';
      readonly type: string;
      readonly id: string;
      readonly config: Record<string, unknown>;
      readonly enabled?: boolean;
      readonly label?: string;
    }
  | { readonly op: 'save'; readonly id: string; readonly config: Record<string, unknown> };

/** Who is calling, as the mount worked it out; never a header. */
export interface ConnectionWriteCaller {
  /** Whether the account owner bar passes: the secret rules' person. Read once per call. */
  readonly owner: boolean;
  /** The agent the registry verified, if any. */
  readonly identity?: AgentIdentity;
  /** Whether the request presented an agent header, resolved or not. */
  readonly agentPresented: boolean;
  /** The person at this computer with no program credential; read only when asked. */
  readonly personHere: () => boolean;
}

/** What the mount handed the call about who is calling: never a header. */
interface ConnectionWriteRequest {
  /** The request's facts, absent below the HTTP mount. */
  readonly request?: CapabilityRequestFacts;
  /** The agent the registry verified, if any. */
  readonly identity?: AgentIdentity;
  /** Whether the request presented an agent header, resolved or not. */
  readonly agentIdentityPresented?: boolean;
}

/** The hand routes' own code for these writes, handed over at boot. */
export interface ConnectionWritePort {
  /** Whether a settings confirm is held: once an owner exists, so there is a password to ask for. */
  confirmHolds(): boolean;
  /** Who is calling, read from what the mount handed over. */
  callerOf(call: ConnectionWriteRequest): ConnectionWriteCaller;
  /**
   * Whether the call is held: only the owner's own call, once an owner exists, and only when
   * it would be held as {@link heldStatement} holds it.
   */
  holds(call: ConnectionSettingCall, request: CapabilityRequestFacts | undefined): boolean;
  /** For the owner's call, the statement it is held with, or `undefined` when it runs at once. */
  heldStatement(call: ConnectionSettingCall): StepUpStatement | undefined;
  /**
   * Run a call that is not held, or one the owner confirmed: refused, or answered with the
   * body the hand route answered with. Refusals are tool errors from the fixed table.
   */
  runSetting(
    call: ConnectionSettingCall,
    caller: ConnectionWriteCaller,
    confirmed: boolean
  ): Promise<unknown>;
  /** The confirm's statement for a connection, or the hand route's `404`. */
  confirmStatement(id: string, fingerprint: string): StepUpStatement;
  /**
   * Confirm a connection's settings, or take the confirm back (`fingerprint: null`). With no
   * owner, the person at this computer only; with one, only a call they confirmed.
   */
  confirmSettings(
    id: string,
    fingerprint: string | null,
    caller: ConnectionWriteCaller,
    confirmed: boolean
  ): Promise<void>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The chat connection writes (`routes/relay-adapter-setting-routes.ts`), while a manager runs. */
    relayConnectionWrites?: ConnectionWritePort;
  }
}

/** The port, or the `/api` 404 while chat connections are not running. */
function writesOf(deps: CapabilityDeps): ConnectionWritePort {
  if (!deps.relayConnectionWrites) refuseRelay('RELAY_OFF');
  return deps.relayConnectionWrites;
}

/** The caller, from what the registry verified and the request's own facts. */
const callerOf = (deps: CapabilityDeps, context: CapabilityHandlerContext) =>
  writesOf(deps).callerOf(context);

/** The `403` the hold's confirm answers once its caller is no longer the owner. */
const SETTING_OWNER_COPY = {
  personOnly: 'Only a person can give a connection this setting.',
  ownerOnly: 'Only the owner of this DorkOS can give a connection this setting.',
} as const satisfies AccountOwnerCopy;

/** What test, add and save may refuse with. */
const SETTING_ERRORS = {
  400: { description: '`invalid_request`: the settings don’t pass their checks.' },
  403: {
    description:
      '`forbidden` (a turn DorkOS can’t vouch for tried to enter or move a secret), ' +
      '`person_only` or `owner_only`: this caller may not make that change.',
  },
  500: { description: '`internal_error`: the change could not be made.' },
} as const;

/**
 * The hold the three setting writes share: the owner's call only, held when the hand route held
 * it, as the step-up kind its statement picks.
 *
 * @param toCall - The call the port runs, from the parsed input.
 */
function settingHold<Input>(toCall: (input: Input) => ConnectionSettingCall) {
  return {
    actions: ['relay.allowlist', 'connection.use-setting', 'connection.credential'] as const,
    readsRequest: true as const,
    when: (input: Input, deps: CapabilityDeps, call: HoldCall) =>
      writesOf(deps).holds(toCall(input), call.request),
    statement: (deps: CapabilityDeps, input: Input, call: HoldCall) => {
      const statement = writesOf(deps).heldStatement(toCall(input));
      // With no request (in-process), every call is held, even one with nothing to confirm.
      if (!statement && !call.request) {
        refuseRelay('RELAY_CONNECTION_PERSON_HERE', { error: S.personHereSetting });
      }
      if (!statement) throw new Error('A held connection write has nothing to hold.');
      return statement;
    },
  };
}

/** The HTTP half of the setting writes' hold. */
const SETTING_SURFACE = {
  precheck: 'relay-connections',
  stepUp: { kind: 'hold', recheck: 'account-owner' },
  accountOwnerCopy: SETTING_OWNER_COPY,
} as const;

type TestInput = z.infer<typeof AdapterTestRequestSchema>;
const testCall = ({ type, config }: TestInput): ConnectionSettingCall => ({
  op: 'test',
  type,
  config,
});

/** `relay.test_connection`: try settings without saving them. */
const testConnectionCapability = defineCapability({
  id: 'relay.test_connection',
  title: 'Test a chat connection’s settings',
  description:
    'Connects with the settings given and saves nothing. When the owner’s test reads one of ' +
    'their `env:` or `keychain:` settings, it waits until they confirm it’s them (`428`).',
  tier: 'act',
  area: null,
  areaNote: 'setting up this computer’s chat connections, as the app does',
  input: AdapterTestRequestSchema,
  output: z.object({
    ok: z.boolean(),
    error: z.string().optional(),
    botUsername: z.string().optional(),
  }),
  httpErrors: SETTING_ERRORS,
  stepUpHold: settingHold(testCall),
  surfaces: {
    http: { method: 'post', path: '/api/relay/adapters/config-tests', ...SETTING_SURFACE },
  },
  invoke: (deps, input, context) =>
    writesOf(deps).runSetting(
      testCall(input),
      callerOf(deps, context),
      context.personConfirmedIt === true
    ) as never,
});

type AddInput = z.infer<typeof AdapterCreateRequestSchema>;
const addCall = (input: AddInput): ConnectionSettingCall => {
  const { type, id, config, enabled, label: topLabel } = input;
  // The client may put the label inside config; the top-level field wins.
  const label = topLabel ?? (typeof config.label === 'string' ? config.label : undefined);
  return {
    op: 'add',
    type,
    id,
    config,
    ...(enabled !== undefined ? { enabled } : {}),
    ...(label !== undefined ? { label } : {}),
  };
};

/** `relay.add_connection`: add and start a chat connection. */
const addConnectionCapability = defineCapability({
  id: 'relay.add_connection',
  title: 'Add a chat connection',
  description:
    'Adds a chat connection and starts it. The owner’s add waits until they confirm it’s them ' +
    '(`428`) when it reads their settings, keeps a key they typed, or lets someone approve or ' +
    'message agents. Anyone else may not let someone in.',
  tier: 'act',
  area: null,
  areaNote: 'setting up this computer’s chat connections, as the app does',
  input: AdapterCreateRequestSchema,
  output: z.object({ ok: z.literal(true), id: z.string() }),
  httpErrors: {
    ...SETTING_ERRORS,
    409: { description: '`connection_id_taken`: a connection with that id already exists.' },
    502: {
      description:
        '`connection_saved_not_started`: it was saved, but it couldn’t connect. Fix its token, then turn it on.',
    },
  },
  stepUpHold: settingHold(addCall),
  surfaces: {
    http: { method: 'post', path: '/api/relay/adapters', success: 201, ...SETTING_SURFACE },
  },
  invoke: (deps, input, context) =>
    writesOf(deps).runSetting(
      addCall(input),
      callerOf(deps, context),
      context.personConfirmedIt === true
    ) as never,
});

/** The save's input: the connection from the path, its settings from the body. */
const SaveInput = z.object({
  id: z.string().describe('The connection’s id.'),
  ...AdapterConfigUpdateSchema.shape,
});
type SaveInput = z.infer<typeof SaveInput>;
const saveCall = ({ id, config }: SaveInput): ConnectionSettingCall => ({ op: 'save', id, config });

/** `relay.save_connection`: save a chat connection’s settings. */
const saveConnectionCapability = defineCapability({
  id: 'relay.save_connection',
  title: 'Save a chat connection’s settings',
  description:
    'Saves a connection’s settings. The owner’s save waits until they confirm it’s them (`428`) ' +
    'when it reads their settings, keeps a key they typed, or lets more people reach agents. An ' +
    'agent’s addition goes on a card for the owner (`428`, `agent_raise_card`).',
  tier: 'act',
  area: null,
  areaNote: 'setting up this computer’s chat connections, as the app does',
  input: SaveInput,
  output: z.object({ ok: z.literal(true) }),
  httpErrors: {
    ...SETTING_ERRORS,
    404: { description: '`not_found`: no connection with that id.' },
  },
  stepUpHold: settingHold(saveCall),
  surfaces: {
    http: { method: 'patch', path: '/api/relay/adapters/{id}/config', ...SETTING_SURFACE },
  },
  invoke: (deps, input, context) =>
    writesOf(deps).runSetting(
      saveCall(input),
      callerOf(deps, context),
      context.personConfirmedIt === true
    ) as never,
});

/** The owner bar on the confirm routes, in their own words. */
const CONFIRM_SURFACE = {
  audience: 'person',
  callerBar: 'account-owner',
  accountOwnerCopy: {
    personOnly: 'Only a person can confirm this setting.',
    ownerOnly: 'Only the owner of this DorkOS can confirm this setting.',
  },
  precheck: 'relay-connections',
} as const;

/** `relay.confirm_connection_settings`: the owner confirms what a paused connection sends. */
const confirmConnectionSettingsCapability = defineCapability({
  id: 'relay.confirm_connection_settings',
  title: 'Confirm the settings a chat connection may send',
  description:
    'The owner confirms a connection paused because it names `env:` or `keychain:` settings ' +
    'nobody confirmed. `fingerprint` names exactly the summary the owner was shown. Once an ' +
    'owner exists, they confirm it’s them first (`428`); before that, only the person at this ' +
    'computer may confirm, with no sheet.',
  tier: 'act',
  area: null,
  areaNote: 'the owner confirms a connection’s settings in person',
  input: z.object({
    id: z.string().describe('The connection’s id.'),
    fingerprint: z.string().describe('The summary of settings the owner was shown.'),
  }),
  output: z.object({ ok: z.literal(true) }),
  httpErrors: {
    404: { description: '`not_found`: no connection with that id.' },
    412: {
      description:
        '`precondition_failed`: the connection changed since the owner looked. Check it, then confirm again.',
    },
    500: { description: '`internal_error`: the setting could not be confirmed.' },
  },
  stepUpHold: {
    action: 'connection.confirm-setting',
    // No owner yet: no password to ask for, so the person at this computer goes on.
    when: (_input, deps) => writesOf(deps).confirmHolds(),
    statement: (deps, { id, fingerprint }) => writesOf(deps).confirmStatement(id, fingerprint),
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/relay/adapters/{id}/confirm-references',
      ...CONFIRM_SURFACE,
      stepUp: { kind: 'hold' },
      inputRefusal: { detail: 'Say which settings you confirmed.' },
    },
  },
  invoke: async (deps, { id, fingerprint }, context) => {
    await writesOf(deps).confirmSettings(
      id,
      fingerprint,
      callerOf(deps, context),
      context.personConfirmedIt === true
    );
    return { ok: true as const };
  },
});

/** `relay.unconfirm_connection_settings`: take a confirm back, pausing the connection again. */
const unconfirmConnectionSettingsCapability = defineCapability({
  id: 'relay.unconfirm_connection_settings',
  title: 'Take back a confirmed setting',
  description:
    'Undoes the confirm: the connection pauses again until its settings are confirmed. It only ' +
    'narrows, so it answers at once, but only to the owner.',
  tier: 'act',
  area: null,
  areaNote: 'the owner confirms a connection’s settings in person',
  input: z.object({ id: z.string().describe('The connection’s id.') }),
  output: z.object({ ok: z.literal(true) }),
  httpErrors: {
    404: { description: '`not_found`: no connection with that id.' },
    500: { description: '`internal_error`: the confirm could not be taken back.' },
  },
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/relay/adapters/{id}/confirm-references',
      ...CONFIRM_SURFACE,
    },
  },
  invoke: async (deps, { id }, context) => {
    await writesOf(deps).confirmSettings(id, null, callerOf(deps, context), false);
    return { ok: true as const };
  },
});

/** The chat connection writes, in the order the table above lists them. */
export const RELAY_CONNECTION_WRITES = [
  testConnectionCapability,
  addConnectionCapability,
  saveConnectionCapability,
  confirmConnectionSettingsCapability,
  unconfirmConnectionSettingsCapability,
] as const;
