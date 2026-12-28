/**
 * Works out what the permission gate answers for every action DorkOS declares, for
 * `permission-answers.test.ts`.
 *
 * Each answer is a real `registry.invoke` on the whole composed registry, so the caller proofs,
 * the member gate, the refusals before the gate, the permission, the escalation and the tier gate
 * all run as they do in the server. Only these stand in, because a call needs a running
 * service to reach them: the action's own handler (which reports that the call got through), the
 * text a card or a confirmation shows, and what a connected app says about the call. A refusal a
 * handler makes by itself is therefore not in these answers.
 *
 * @module services/core/capabilities/__tests__/permission-answers-harness
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { ApprovalServiceAction } from '@dorkos/shared/approval-schemas';
import { PERSON_ONLY_CODE } from '@dorkos/shared/capabilities';
import { noopLogger } from '@dorkos/shared/logger';
import { CARRIED_OUTSIDER_LEVEL } from '@dorkos/shared/permission-semantics';
import {
  PERMISSION_PRESET_TABLES,
  type AgentPermissions,
  type PermissionConfigInput,
  type PermissionPreset,
  type PermissionState,
} from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';

import { permissionActions, type PermissionActionInfo } from '../../permissions/index.js';
import { registerNotifyUserHold } from '../../../../startup/steps/capability-wiring/notify-user-hold.js';
import { registerRoomWriteHolds } from '../../../../startup/steps/capability-wiring/room-write-holds.js';
import { cancelWindowFor } from '../../../connectors/execution/destructive-hold-window.js';
import type { DestructiveHoldService } from '../../../connectors/execution/destructive-hold.js';
import { createCapabilityAuthorityBinding } from '../../../connectors/principal/capability-authority-binding.js';
import { createServerPrincipal } from '../../../connectors/principal/server-principal.js';
import type { RoomService } from '../../../rooms/index.js';
import { registerClaudeCodeFacts } from '../../../../startup/register-claude-code-facts.js';
import { registerRoomPreGateChecks } from '../../../rooms/attachments/protected-file-checks.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import type { ApprovalService } from '../../approvals/index.js';
import { initConfigManager } from '../../config-manager.js';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import { recordTurnLevels } from '../../turn-power/turn-levels.js';
import type { CapabilityDefinition } from '../capability-definition.js';
import { ConfirmFirstRequired } from '../declarations/confirm-first.js';
import { gateViewOf } from '../declarations/gate-action.js';
import { CAPABILITY_SERVICES } from '../declarations/requires.js';
import { StepUpRequired } from '../declarations/step-up-hold.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import { initPermissionGate, resetPermissionGate } from '../permission-enforcement.js';
import {
  composeRegistry,
  type CapabilityInvocationContext,
  type CapabilityRegistry,
} from '../registry.js';
import {
  CapabilityGateRefusal,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../tier-enforcement.js';
import { conformanceSampleInputs } from './capability-conformance-samples.js';

/** One answer, and the words for it. */
export const ANSWER_WORDS = {
  r: 'the gate lets it through',
  a: 'asks',
  x: 'refused',
  w: 'waits 60 seconds, then the gate lets it through',
  c: 'can wait for a person to confirm it’s them',
  d: 'another caller’s door',
} as const;

/** One answer's letter; `d` is a door only a person, a program or a chat's own shell opens. */
export type Answer = keyof typeof ANSWER_WORDS;

/** The presets, in the order an answer string lists them; `null` is none chosen. */
export const PRESETS: readonly (PermissionPreset | null)[] = [
  ...(Object.keys(PERMISSION_PRESET_TABLES) as PermissionPreset[]),
  null,
];

/** Where a saved choice sits, `none` for no saved choice. */
export const LAYERS = [
  'none',
  'agent action',
  'agent area',
  'everyone action',
  'everyone area',
] as const;

/** One place a saved choice can sit. */
export type Layer = (typeof LAYERS)[number];

/** Who is calling, and what the chat is set to. */
export const TURNS = [
  'team, below Full',
  'team, Full',
  'outside words, below Full',
  'outside words, Full',
  'nobody watching, below Full',
  'nobody watching, Full',
  'no agent named',
] as const;

/** One kind of calling turn. */
export type Turn = (typeof TURNS)[number];

/** What one action answers: for each turn and layer, one letter per preset. */
export type ActionAnswers = Record<Turn, Record<Layer, string>>;

/** The calling agent. */
export const AGENT: AgentIdentity = {
  agentPath: '/made-up/agents/ivo',
  displayName: 'Ivo',
  createdAt: '2026-11-01T00:00:00.000Z',
};

/** Thrown by every stand-in handler: the call got through. */
class Reached extends Error {}
/** Thrown by the stand-in hold service: the call started its cancel window. */
class Waits extends Error {}

const sessionOf = (turn: Turn) => `answers-${turn.replace(/\W+/g, '-')}`;

const TURN_OPTS: Partial<Record<Turn, MessageOpts>> = {
  'outside words, below Full': { permissionCeiling: CARRIED_OUTSIDER_LEVEL },
  'outside words, Full': { permissionCeiling: CARRIED_OUTSIDER_LEVEL },
  'nobody watching, below Full': { unattended: true },
  'nobody watching, Full': { unattended: true },
};

/** Run one turn of each kind, so the server's own record says what each calling chat is. */
async function runTurns(): Promise<void> {
  for (const turn of TURNS) {
    if (turn === 'no agent named') continue;
    const runtime = recordTurnLevels(
      {
        type: 'claude-code',
        getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
        async *sendMessage(): AsyncGenerator<StreamEvent> {
          yield { type: 'done', data: {} } as StreamEvent;
        },
      } as unknown as AgentRuntime,
      () => (turn.endsWith('below Full') ? 'acceptEdits' : 'bypassPermissions')
    );
    for await (const _event of runtime.sendMessage(sessionOf(turn), 'hi', TURN_OPTS[turn])) {
      // drain
    }
  }
}

/** What the connector preflight says of a write or a delete that reaches people outside. */
const connectorPreflight: NonNullable<CapabilityDefinition['preflight']> = async () => ({
  authorityBinding: createCapabilityAuthorityBinding({
    digest: 'made-up-digest',
    ownerKind: 'local_install',
    ownerId: 'made-up-install',
    agentId: 'ivo',
    connectionId: 'made-up-connection',
    operationRevisionId: 'made-up-operation',
  }),
  outward: true,
  approvalServiceAction: {
    serviceId: 'madeup',
    serviceName: 'Made-up Mail',
    accountLabel: 'ivo@example.com',
    actionName: 'Change something',
    details: [],
  } satisfies ApprovalServiceAction,
});

const holds = {
  start: async () => {
    throw new Waits();
  },
} as unknown as DestructiveHoldService;

/** The older action each split capability is decided as for an agent, with no folder to read. */
const DECIDED_AS: Record<string, string> = {
  'marketplace.apply_updates': 'marketplace.install',
  'marketplace.create_dev_link': 'marketplace.link',
  'marketplace.install_package': 'marketplace.install',
  'marketplace.uninstall_package': 'marketplace.uninstall',
};

function olderCall(id: string): { id: string; input: unknown; change?: string } {
  const older = DECIDED_AS[id];
  if (!older) throw new Error(`Say which older action "${id}" is decided as.`);
  return {
    id: older,
    input: INPUTS[older],
    ...(older === 'marketplace.link' ? { change: 'made-up' } : {}),
  };
}

/** One action with its real declarations and a handler that only says it was reached. */
function standIn(capability: CapabilityDefinition): CapabilityDefinition {
  return {
    ...capability,
    ...(capability.preflight ? { preflight: connectorPreflight } : {}),
    ...(capability.cancelWindow
      ? {
          cancelWindow: async (_deps, _input, context, preflight) =>
            cancelWindowFor(holds, context, preflight),
        }
      : {}),
    ...(capability.describeApprovalChange
      ? { describeApprovalChange: async () => 'one setting changes' }
      : {}),
    // Whether this call must be confirmed reads a running service: say it must. So the answer is
    // that the action can wait for a person, never when it does.
    ...(capability.stepUpHold
      ? {
          stepUpHold: {
            ...capability.stepUpHold,
            // A `held` split holds every call a person makes, so it may have no `when`.
            when: capability.callerSplit?.person === 'held' ? undefined : () => true,
            statement: () => ({
              target: 'made-up',
              input: {},
              reason: 'Change something.',
              // A hold that picks its kind per call must name one it declares.
              ...(capability.stepUpHold?.actions
                ? { action: capability.stepUpHold.actions[0] }
                : {}),
            }),
          },
        }
      : {}),
    ...(capability.callerSplit?.gateAs
      ? { callerSplit: { ...capability.callerSplit, gateAs: () => [olderCall(capability.id)] } }
      : {}),
    invoke: async () => {
      throw new Reached();
    },
  };
}

const CONNECTOR_CALL = {
  connectionId: 'made-up-connection',
  operationRevisionId: 'made-up-operation',
  arguments: {},
};

/** The simplest valid input for each action, `{}` where that parses. */
const INPUTS: Record<string, unknown> = {
  ...conformanceSampleInputs({
    sandboxCwd: '/made-up/folder',
    roomId: 'made-up-room',
    roomSlug: 'made-up-room',
  }),
  // A raise, since lowering the number never asks.
  'runtimes.set_max_agent_chats': { value: 64, before: 8, reason: 'more work' },
  'approvals.withdraw': { approvalId: 'made-up-approval' },
  'connectors.approve_request': { requestId: 'made-up-request' },
  'connectors.cancel_held_action': { holdId: 'made-up-hold' },
  'connectors.execute_read': CONNECTOR_CALL,
  'connectors.execute_write': CONNECTOR_CALL,
  'connectors.execute_destructive': CONNECTOR_CALL,
  'connectors.execute_linear_query': {
    connectionId: 'made-up-connection',
    linearQuery: { document: '{ viewer { id } }' },
  },
  'connectors.get_connection_request': { requestId: 'made-up-request' },
  'connectors.list_granted_operations': { connectionId: 'made-up-connection' },
  'connectors.narrow_agent_access': {
    agentId: 'made-up-agent',
    connectionId: 'made-up-connection',
    to: 'none',
    reason: 'no longer needed',
  },
  'connectors.narrow_own_access': { connectionId: 'made-up-connection', to: 'none' },
  'connectors.request_connection': {
    version: 1,
    serviceSlug: 'madeup',
    reason: 'to read mail',
    access: 'read',
  },
  'connectors.undo_access_change': { changeId: 'made-up-change' },
  'local_browser.act': {
    action: { kind: 'navigate', revision: 0, url: 'https://example.com' },
  },
  'local_browser.ask_person': { reason: 'wall' },
  'todo_promises.add': { what: 'Send the notes' },
  'todo_promises.update': { id: 'made-up-promise', state: 'kept' },
  'todos.add': { what: 'Send the notes', assignee: 'ivo' },
  'todos.run_again': { id: 'made-up-todo' },
  'todos.update': { id: 'made-up-todo', state: 'kept' },
  'work-claims.claim': { key: 'made-up-work' },
  'work-claims.release': { key: 'made-up-work' },
  'work-graph.record-pr': { pr: 'PR #42' },
};

/** The whole registry with stand-in handlers, and every action it holds. */
export function answeringRegistry(): CapabilityRegistry {
  const byDomain = new Map<string, CapabilityDefinition[]>();
  for (const capability of composeCapabilityRegistryForDocs().capabilities) {
    const name = capability.id.split('.')[0]!;
    byDomain.set(name, [...(byDomain.get(name) ?? []), standIn(capability)]);
  }
  return composeRegistry(
    [...byDomain].map(([name, capabilities]) => ({ name, capabilities })),
    { logger: noopLogger, runningServices: () => new Set(CAPABILITY_SERVICES) }
  );
}

/** The settings with one saved choice at a layer, on the action or on its area. */
function savedAt(
  capability: Pick<CapabilityDefinition, 'area'>,
  gateId: string,
  layer: Layer,
  state: PermissionState
): { agent: AgentPermissions; defaults: PermissionConfigInput['defaults'] } {
  const saved = layer.endsWith('action')
    ? { areas: {}, actions: { [gateId]: state } }
    : layer.endsWith('area') && capability.area
      ? { areas: { [capability.area]: state }, actions: {} }
      : { areas: {}, actions: {} };
  const empty = { areas: {}, actions: {} };
  return layer.startsWith('agent')
    ? { agent: saved, defaults: empty }
    : { agent: empty, defaults: saved };
}

/** The refusals that say the door is for another kind of caller. */
const OTHER_DOORS = new Set<string>([
  PERSON_ONLY_CODE,
  'PROGRAM_KEY_REQUIRED',
  'CHAT_TOKEN_REQUIRED',
]);

/** The refusals that say a service this harness should stand in for is missing. */
const NO_ANSWER = new Set(['NOT_READY', 'RELAY_OFF', 'CONNECTOR_PRINCIPAL_REQUIRED']);

/** What a call threw, as one letter; anything that is not an answer is thrown on. */
function answerFrom(id: string, err: unknown): Answer {
  if (err instanceof Reached) return 'r';
  if (err instanceof Waits) return 'w';
  if (err instanceof CapabilityGateRefusal) {
    return err.decision.outcome === 'approval_required' ? 'a' : 'x';
  }
  if (err instanceof ConfirmFirstRequired || err instanceof StepUpRequired) return 'c';
  if (err instanceof CapabilityToolError) {
    const code = (err.payload as { code?: string }).code;
    if (code && OTHER_DOORS.has(code)) return 'd';
    if (code && !NO_ANSWER.has(code)) return 'x';
  }
  throw new Error(`${id} gave no answer`, { cause: err });
}

/**
 * What a call inside the server hands the registry for one kind of turn. None carries the facts of
 * a web request, so an action whose wait depends on them always waits here.
 */
function contextFor(id: string, turn: Turn): CapabilityInvocationContext {
  if (turn === 'no agent named') return { mcpServer: 'external' };
  const sessionId = sessionOf(turn);
  return {
    identity: AGENT,
    sessionId,
    mcpServer: 'in-session',
    // The connected-app tools are reached as the turn's own runtime.
    ...(id.startsWith('connectors.execute_')
      ? {
          serverPrincipal: createServerPrincipal({
            kind: 'runtime',
            owner: { kind: 'local' },
            agentPath: AGENT.agentPath,
            agentId: 'ivo',
            canonicalSessionId: sessionId,
          } as never),
        }
      : {}),
  };
}

/** What {@link everyAnswer} found. */
export interface EveryAnswer {
  /** The answers for each saved state, by the id the gate and the permissions page use. */
  readonly answers: Readonly<Record<PermissionState, ReadonlyMap<string, ActionAnswers>>>;
  /** The actions the permissions page is built from, read under the same settings. */
  readonly actions: PermissionActionInfo[];
}

/**
 * Ask the gate about every action in every case, with each state saved at each place.
 *
 * @returns The answers, and the actions the permissions page is built from.
 */
export async function everyAnswer(): Promise<EveryAnswer> {
  // Rooms with a guest in them, so a write into one shows its hold.
  const rooms = () => ({ teamForReads: () => null }) as unknown as RoomService;
  registerRoomPreGateChecks();
  // The protected-path policy refuses every folder until boot hands it the account folders.
  registerClaudeCodeFacts();
  registerRoomWriteHolds({ rooms });
  registerNotifyUserHold(() => undefined);
  const home = mkdtempSync(path.join(os.tmpdir(), 'permission-answers-'));
  try {
    initConfigManager(home);
    let config: PermissionConfigInput = { preset: null, defaults: { areas: {}, actions: {} } };
    let agent: AgentPermissions = {};
    initPermissionGate({ readConfig: () => config, readAgentPermissions: async () => agent });
    initCapabilityTierGate({
      approvals: {
        request: () => ({
          approvalId: 'made-up-approval',
          requestCode: 'made-up-code',
          token: 'made-up-token',
          expiresAt: '2026-11-01T00:00:00.000Z',
        }),
      } as unknown as ApprovalService,
    });
    await runTurns();
    const registry = answeringRegistry();
    const answersWith = async (state: PermissionState) => {
      const answers = new Map<string, ActionAnswers>();
      for (const capability of registry.capabilities) {
        const gateId = gateViewOf(capability).id;
        const rows = {} as ActionAnswers;
        for (const turn of TURNS) {
          rows[turn] = {} as Record<Layer, string>;
          const context = contextFor(capability.id, turn);
          for (const layer of LAYERS) {
            const saved = savedAt(capability, gateId, layer, state);
            agent = saved.agent;
            let cells = '';
            for (const preset of PRESETS) {
              config = { preset, defaults: saved.defaults };
              cells += await registry
                .invoke(capability.id, INPUTS[capability.id] ?? {}, context)
                .then(
                  () => {
                    throw new Error(`${capability.id} returned without reaching its handler`);
                  },
                  (err: unknown) => answerFrom(capability.id, err)
                );
            }
            rows[turn][layer] = cells;
          }
        }
        answers.set(gateId, rows);
      }
      return answers;
    };
    return {
      answers: {
        allowed: await answersWith('allowed'),
        ask: await answersWith('ask'),
        blocked: await answersWith('blocked'),
      },
      // Read while the settings folder is still there: some rows depend on a setting.
      actions: permissionActions(registry),
    };
  } finally {
    resetPermissionGate();
    resetCapabilityTierGate();
    rmSync(home, { recursive: true, force: true });
  }
}
