/**
 * The deps of the A1 train's route-backed doors (DOR-4978), built for
 * {@link module:startup/steps/capabilities} from the route deps the hand routes
 * held, each only where its hand routes were mounted: the terminals,
 * saving a chat folder, a project's agent files, the instructions views, the
 * approvals waiting, the installed Shapes, the claim feed (Relay on
 * and the claim feed's store up), Relay's message and connection doors, the person's profile writes, the push
 * devices and their key, where a chat that ran out of usage could continue, and
 * the Activity rows a removed chat connection and a chat route change leave.
 *
 * @module startup/steps/capability-wiring/route-door-deps
 */
import type { CapabilityDeps } from '../../../services/core/capabilities/capability-definition.js';
import { claimFeedDepsFrom } from '../../../services/relay/claim-feed/claim-feed-capabilities.js';
import { relayBusDepsFrom } from '../../../services/relay/bus-doors/relay-bus-deps.js';
import { relayLabelSources } from './relay-label-sources.js';
import { harnessStatusReader } from '../../../services/harness/status-read.js';
import { agentFileWrites } from '../../../services/harness/agent-files/agent-file-writes.js';
import { createComputerAsks } from '../../../services/core/approvals/computer-asks/index.js';
import { personInstructionsViews } from '../../../services/runtimes/context-preview/person-views.js';
import { mcpConfigReader } from './mcp-config-reader.js';
import { shapeListDepsFrom } from '../../../services/shapes/shape-list-capability.js';
import type { HonoApiDeps } from '../../../http/hono-api.js';
import { profileDoorDeps } from '../../../routes/profile.js';
import { docRouteAllowedRecorder } from '../../../routes/canvas-doc-route-controls.js';
import { connectionWritePort } from '../../../routes/relay-adapter-setting-routes.js';
import type { ConnectionWriteCaller } from '../../../services/relay/bus-doors/relay-connection-writes.js';
import {
  activityActorForIdentity,
  personActivityActor,
} from '../../../services/record/activity/activity-actor.js';
import type { ChatRouteRemovedRecorder } from '../../../services/relay/agent-tools/binding-tools.js';
import type {
  ChatRouteChange,
  ChatRouteChangeRecorder,
} from '../../../services/relay/chat-routes/chat-route-writes.js';
import type { ActivityService } from '../../../services/record/activity/activity-service.js';
import { projectsOfFolders } from '../../../services/projects/project-registry.js';
import { recordAudit } from '../../../services/record/audit/audit-trail.js';
import {
  ContinueError,
  cancelAutoContinue,
  continueOptions,
} from '../../../services/session/fleet/continue-service.js';
import type { TerminalDoorDeps } from '../../../services/core/runtime-doors/terminal/terminal-capabilities.js';
import { TerminalLimitError, type TerminalManager } from '../../../services/terminal/index.js';
import type {
  CancelContinueRefusal,
  ContinueOptionsDeps,
} from '../../../services/core/runtime-doors/continue-options-capability.js';

/** Every way the continue service refuses to cancel a handoff. */
const CANCEL_REFUSALS: ReadonlySet<string> = new Set<CancelContinueRefusal>([
  'NO_LIMIT',
  'NOT_HANDING_OFF',
  'ALREADY_MOVED',
  'MOVING',
  'FLOW_UNREACHABLE',
]);

/**
 * Where a chat that ran out of usage could continue, read through the continue
 * service: `no-limit` for a chat that never ran out, its only refusal there.
 * Cancelling its pending handoff runs there too, each refusal by its code.
 *
 * @internal Exported for testing.
 */
export const continueOptionsDeps: ContinueOptionsDeps = {
  read: async (sessionId) => {
    try {
      return await continueOptions(sessionId);
    } catch (err) {
      if (err instanceof ContinueError && err.code === 'NO_LIMIT') return 'no-limit';
      throw err;
    }
  },
  cancel: async (sessionId) => {
    try {
      return { plan: await cancelAutoContinue(sessionId) };
    } catch (err) {
      if (err instanceof ContinueError && CANCEL_REFUSALS.has(err.code)) {
        return err.code as CancelContinueRefusal;
      }
      throw err;
    }
  },
};

/**
 * The Activity row a removed chat connection leaves (`relay.remove_connection`):
 * a person-only door (`audience: 'person'`), so the registry refused every agent
 * and key before it ran, and the person removed it.
 *
 * @param activity - The Activity feed.
 * @returns What the removal calls once the connection is gone.
 * @internal Exported for testing.
 */
export function connectionRemovedRecorder(
  activity: Pick<ActivityService, 'emit'>
): (id: string, name: string) => Promise<void> {
  return async (id, name) => {
    await activity.emit({
      ...personActivityActor(),
      category: 'relay',
      eventType: 'relay.adapter_removed',
      resourceType: 'adapter',
      resourceId: id,
      resourceLabel: name,
      summary: `Removed ${name} adapter`,
    });
  };
}

/**
 * The Activity row an added chat connection leaves (`relay.add_connection`), naming who added
 * it as its hand route did: the agent, a token that did not verify, or the person.
 *
 * @param activity - The Activity feed.
 */
function connectionAddedRecorder(
  activity: Pick<ActivityService, 'emit'>
): (id: string, name: string, caller: ConnectionWriteCaller) => Promise<void> {
  return async (id, name, { identity, agentPresented }) => {
    await activity.emit({
      ...(agentPresented ? activityActorForIdentity(identity) : personActivityActor()),
      category: 'relay',
      eventType: 'relay.adapter_added',
      resourceType: 'adapter',
      resourceId: id,
      resourceLabel: name,
      summary: `Added ${name} adapter`,
      linkPath: '/',
    });
  };
}

/**
 * The Activity row a removed chat route leaves (`relay.delete_binding`), naming who the
 * registry verified: the agent, a token that did not verify, or the person
 * (`readActivityActor`'s three answers).
 *
 * @param activity - The Activity feed.
 * @internal Exported for testing.
 */
export function chatRouteRemovedRecorder(
  activity: Pick<ActivityService, 'emit'>
): ChatRouteRemovedRecorder {
  return async ({ id, agentId, adapterName }, { identity, agentIdentityPresented }) => {
    const actor =
      identity || agentIdentityPresented
        ? activityActorForIdentity(identity)
        : personActivityActor();
    await activity.emit({
      ...actor,
      category: 'config',
      eventType: 'config.binding_deleted',
      resourceType: 'binding',
      resourceId: id,
      summary: `Deleted binding: ${agentId} \u2192 ${adapterName}`,
    });
  };
}

/** What each chat route change says in the Activity feed, as its hand route wrote it. */
const CHAT_ROUTE_SUMMARY: Record<ChatRouteChange['kind'], (change: ChatRouteChange) => string> = {
  created: ({ binding, adapterName }) =>
    `Created binding: ${binding.agentId} \u2192 ${adapterName}`,
  updated: ({ binding, adapterName }) =>
    `Updated binding: ${binding.agentId} \u2192 ${adapterName}`,
  moved: ({ binding, adapterName }) =>
    `Moved binding: ${binding.chatId ?? binding.adapterId} \u2192 ${adapterName} (${binding.agentId})`,
};

/**
 * The Activity row an added, changed or moved chat route leaves (the chat route
 * capabilities, A1 ruling R6), naming who the registry verified: the agent, a
 * token that did not verify, or the person (`readActivityActor`'s three answers).
 *
 * @param activity - The Activity feed.
 */
export function chatRouteChangedRecorder(
  activity: Pick<ActivityService, 'emit'>
): ChatRouteChangeRecorder {
  return async (change, { identity, agentIdentityPresented }) => {
    const actor =
      identity || agentIdentityPresented
        ? activityActorForIdentity(identity)
        : personActivityActor();
    const { binding } = change;
    await activity.emit({
      ...actor,
      category: 'config',
      eventType: change.kind === 'created' ? 'config.binding_created' : 'config.binding_updated',
      resourceType: 'binding',
      resourceId: binding.id,
      resourceLabel: `${binding.agentId} \u2192 ${binding.adapterId}`,
      summary: CHAT_ROUTE_SUMMARY[change.kind](change),
      linkPath: '/',
    });
  };
}

/**
 * The terminals the terminal doors open and close: the manager's own, with its limit said as
 * `'full'`, so the door never imports terminal code.
 *
 * @param terminals - The terminal manager.
 * @internal Exported for testing.
 */
export function terminalDoors(
  terminals: Pick<TerminalManager, 'create' | 'destroy'>
): TerminalDoorDeps {
  return {
    create: async (request, hooks) => {
      try {
        return { id: await terminals.create(request, hooks) };
      } catch (err) {
        if (err instanceof TerminalLimitError) return 'full';
        throw err;
      }
    },
    destroy: (id) => {
      terminals.destroy(id);
    },
  };
}

/**
 * The route-backed doors' deps, from the route deps the hand routes held.
 *
 * @param deps - The route deps startup built.
 */
export function routeDoorDeps(
  deps: Pick<
    HonoApiDeps,
    | 'terminal'
    | 'harness'
    | 'shapes'
    | 'relay'
    | 'unclaimedChats'
    | 'profile'
    | 'push'
    | 'docChannel'
    | 'activity'
    | 'agentInstructions'
    | 'approvals'
    | 'sessionLocations'
    | 'sessions'
  >
): Pick<
  CapabilityDeps,
  | 'terminalDoorDeps'
  | 'sessionLocationDeps'
  | 'harnessStatusDeps'
  | 'harnessWriteDeps'
  | 'instructionsViewDeps'
  | 'pendingApprovalDeps'
  | 'mcpConfigDeps'
  | 'shapeListDeps'
  | 'claimFeedDeps'
  | 'claimChatDeps'
  | 'relayBusDeps'
  | 'relayConnectionDoorDeps'
  | 'relayConnectionWrites'
  | 'roomControlAudit'
  | 'profileDoorDeps'
  | 'recordConnectionRemoved'
  | 'recordChatRouteRemoved'
  | 'recordChatRouteChanged'
  | 'pushDoorDeps'
  | 'continueOptionsDeps'
  | 'canvasDocReadDeps'
  | 'canvasDocWriteDeps'
> {
  return {
    // Where a chat that ran out could continue, on every server (DOR-4978).
    continueOptionsDeps,
    // An agent folder's MCP servers, on every server as its hand route was (DOR-4978).
    mcpConfigDeps: mcpConfigReader,
    // Opening and closing a terminal, wherever one runs.
    ...(deps.terminal && { terminalDoorDeps: terminalDoors(deps.terminal) }),
    // The folders a person starts chats in, and the chats started there or with an agent.
    ...(deps.sessionLocations && {
      sessionLocationDeps: {
        store: deps.sessionLocations,
        agentPath: (agentId) => deps.sessions?.meshCore?.getProjectPath(agentId),
      },
    }),
    // A project's agent files: the status, Sync now, and moving a skill (DOR-4978).
    ...(deps.harness && {
      harnessStatusDeps: { read: harnessStatusReader({ dorkHome: deps.harness.dorkHome }) },
      harnessWriteDeps: agentFileWrites({
        dorkHome: deps.harness.dorkHome,
        ...(deps.harness.approvals && { asks: createComputerAsks(deps.harness.approvals) }),
      }),
    }),
    // What every agent is told, and what one agent will be told, for a person (DOR-4978).
    ...(deps.agentInstructions && {
      instructionsViewDeps: personInstructionsViews(deps.agentInstructions),
    }),
    // The approvals waiting on a person (DOR-4978).
    ...(deps.approvals && {
      pendingApprovalDeps: {
        approvals: deps.approvals.service,
        resolveProjects: projectsOfFolders,
      },
    }),
    // The installed Shapes, where the marketplace started.
    ...(deps.shapes && { shapeListDeps: shapeListDepsFrom(deps.shapes) }),
    ...claimFeedDepsFrom(deps.relay !== undefined, deps.unclaimedChats),
    // Relay's message and connection doors, where its hand routes were mounted (DOR-4978).
    ...relayBusDepsFrom(deps.relay, relayLabelSources(), recordAudit),
    // Testing, adding and saving a chat connection, and confirming its settings (DOR-4978).
    ...(deps.relay?.adapterManager && {
      relayConnectionWrites: connectionWritePort({
        adapterManager: deps.relay.adapterManager,
        ...(deps.relay.activity && { recordAdded: connectionAddedRecorder(deps.relay.activity) }),
      }),
    }),
    // A person's room controls each leave an audit row (DOR-4978).
    roomControlAudit: recordAudit,
    // The person's profile writes, on `/api/profile` beside its photo routes.
    ...(deps.profile && { profileDoorDeps: profileDoorDeps(deps.profile) }),
    // A removed chat connection, and a chat route change, in the Activity feed (DOR-4978).
    ...(deps.relay?.activity && {
      recordConnectionRemoved: connectionRemovedRecorder(deps.relay.activity),
      recordChatRouteRemoved: chatRouteRemovedRecorder(deps.relay.activity),
      recordChatRouteChanged: chatRouteChangedRecorder(deps.relay.activity),
    }),
    // The push devices and their key, on `/api/push` (DOR-4978).
    ...(deps.push && { pushDoorDeps: deps.push }),
    // A canvas document's reads, on `/api/canvas/docs/{id}` (DOR-5595): the document
    // channel the hand routes read, read at call time.
    canvasDocReadDeps: { channel: () => deps.docChannel },
    // An event a document's page sends, finishing one of its file saves, and a person allowing one
    // of its routes, which leaves an Activity line (DOR-4978).
    canvasDocWriteDeps: {
      channel: () => deps.docChannel,
      recordRouteAllowed: docRouteAllowedRecorder(() => deps.activity),
    },
  };
}
