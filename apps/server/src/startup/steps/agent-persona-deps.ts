/**
 * What the persona move (`agent.migrate_persona`, `services/mesh/doors/agent-persona-capability.ts`)
 * reads, the send policy's, and a direct send's (`agent.send`, `runs.get`, `runs.halt`, DOR-5319),
 * composed here so no domain imports another for them (DOR-4978, the services import boundary).
 * The direct-send deps also register the `agent-send` word source on the space face, so a send's
 * run reads its words from its row, after a restart too.
 *
 * @module startup/steps/agent-persona-deps
 */
import { validateBoundaryOrDorkHome } from '../../lib/boundary.js';
import {
  homeOf,
  readHomeManifest,
  resolveAgentHome,
} from '../../services/core/agent-identity/index.js';
import { boundaryToolError } from '../../services/core/directory/path-refusal.js';
import type { Db } from '@dorkos/db';
import type { MeshCore } from '@dorkos/mesh';
import type { AgentHomeDeps } from '../../services/mesh/doors/agent-persona-capability.js';
import {
  agentSendPolicyDepsFor,
  type AgentSendPolicyDeps,
} from '../../services/mesh/send-policy/send-policy-capabilities.js';
import { recordAudit } from '../../services/record/audit/audit-trail.js';
import { liveProgramIds, programNamesOf } from '../../services/core/auth/programs/program-store.js';
import { markCallerTurnWithSources } from '../../services/core/capabilities/mark-caller-turn.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { peekProjector } from '../../services/session/session-state-projector.js';
import {
  chatHoldsOutsideText,
  chatReadSources,
  sendingChatHolds,
} from '../../services/core/turn-power/chat-outside-words.js';
import { renderChatMessage } from '../../services/conversations/chat-messages/chat-message-fence.js';
import { chatHistoryOf } from '../../services/conversations/chat-messages/chat-message-wiring.js';
import { markedBoundOf } from '../../services/core/turn-power/chat-row/chat-key-limit.js';
import { carriedHoldOf, lastTurnLevelOf } from '../../services/core/turn-power/turn-levels.js';
import {
  callerChatOf,
  type ChatTurnPorts,
} from '../../services/core/capabilities/context/caller-chat.js';
import { withRegisteredNickname } from '../../lib/identity/registered-nickname.js';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import {
  readSendPolicy,
  sendPolicyAdmits,
} from '../../services/mesh/send-policy/send-policy-store.js';
import { getRunRecord } from '../../services/runs/index.js';
import { SendClaims } from '../../services/runs/sends/send-claims.js';
import type { DirectSendDeps } from '../../services/runs/sends/send-deps.js';
import { AGENT_SEND_SOURCE } from '../../services/runs/sends/send-keys.js';
import { SendLimits } from '../../services/runs/sends/send-limits.js';
import { setRunStreamDeps } from '../../services/runs/sends/run-doors.js';
import { touchesRunLaterPlace } from '../../services/session/launch/launch-caller.js';
import { runtimeMessageIdFor } from '../../services/session/message-dispatcher/pause-hold.js';
import { AgentSendStore, agentSendWords } from '../../services/runs/sends/send-store.js';
import { titleSentChats } from '../../services/runs/sends/send-titles.js';
import type { SpaceTurnPort } from '../../services/runs/turn-port.js';
import type { TurnRun } from '../../services/runs/run-types.js';
import { chatStaysOnNow } from '../computers/remote-hand-over.js';

/**
 * The agent a folder belongs to: its home, through any checkout, inside the
 * folders DorkOS may use, with its manifest. A refused path throws the
 * capability refusal the hand route's answer maps to.
 *
 * @internal Exported for testing; the boot wires it through {@link agentDoorDeps}.
 */
export const agentPersonaDeps: AgentHomeDeps = {
  async agentAt(rawPath) {
    let resolved: string;
    try {
      resolved = await validateBoundaryOrDorkHome(rawPath);
    } catch (err) {
      throw boundaryToolError(err) ?? err;
    }
    const home = homeOf(resolveAgentHome(resolved));
    const manifest = home ? await readHomeManifest(home) : null;
    return home && manifest ? { home, manifest: manifest as Record<string, unknown> } : null;
  },
};

/**
 * The agent doors' deps the boot wires: the persona move's, and the send
 * policy's (DOR-5314), so the composer spreads one object.
 *
 * @param db - The machine store that holds `agent_send_policies`.
 * @param mesh - The agent registry, once it has started.
 */
export function agentDoorDeps(
  db: Db,
  mesh: () => Pick<MeshCore, 'get' | 'getByPath'> | undefined
): { agentHomeDeps: AgentHomeDeps; agentSendPolicyDeps: AgentSendPolicyDeps } {
  const agentHomeDeps: AgentHomeDeps = {
    async agentAt(rawPath) {
      const found = await agentPersonaDeps.agentAt(rawPath);
      if (!found) return null;
      const { home, manifest } = found;
      return { home, manifest: withRegisteredNickname(manifest, home, mesh()) };
    },
  };
  return { agentHomeDeps, agentSendPolicyDeps: agentSendPolicyDepsFor(db, mesh, recordAudit) };
}

/**
 * The direct-send deps over the boot's database, the agent registry and the
 * run record.
 *
 * @param db - The machine store, which holds the seats, the sends and the runs.
 * @param mesh - The agent registry, once it has started.
 * @param chatTurn - What names the chat a call comes from (`chatTurnDeps`).
 */
export function directSendDepsFor(
  db: Db,
  mesh: () => Pick<MeshCore, 'get'> | undefined,
  chatTurn: ChatTurnPorts
): { directSendDeps: DirectSendDeps } {
  const store = new AgentSendStore(db);
  let attached: SpaceTurnPort | undefined;
  // The run record is installed before the capabilities, and read at call time
  // after that, so a send and a restart's queued runs both find the source.
  const port = (): SpaceTurnPort | undefined => {
    const now = getRunRecord()?.port;
    if (now && now !== attached) {
      attached = now;
      now.registerSource(AGENT_SEND_SOURCE, agentSendWords(store));
      titleSentChats(now, {
        store,
        nameOf: ({ kind, key }) => {
          const id = key.slice(kind.length + 1);
          if (kind === 'program') return programNamesOf(db, [id]).get(id) ?? 'a program';
          if (kind === 'agent') return mesh()?.get(id)?.name ?? 'an agent';
          return kind === 'peer' ? 'an A2A caller' : undefined;
        },
        rename: async (type, chatId, title, cwd) => {
          const runtime = runtimeRegistry.get(type);
          await runtime.renameSession(runtime.getInternalSessionId(chatId) ?? chatId, title, cwd);
        },
      });
    }
    return now;
  };
  port();
  const built: { directSendDeps: DirectSendDeps } = {
    directSendDeps: {
      store,
      limits: new SendLimits(),
      claims: new SendClaims(),
      port,
      runs: () => getRunRecord()?.store,
      agentExists: (agentId) => mesh()?.get(agentId) !== undefined,
      admits: (agentId, sender) => sendPolicyAdmits(readSendPolicy(db, agentId).policy, sender),
      pausedAgent: (agentId) => agentPause()?.pausedAgent(agentId)?.name,
      runsFilesLater: touchesRunLaterPlace,
      programName: (keyId) => programNamesOf(db, [keyId]).get(keyId) ?? 'Program',
      agentName: (agentId) => mesh()?.get(agentId)?.name ?? 'an agent',
      callingChat: async ({ identity, sessionId, serverPrincipal }) => {
        const chat = await callerChatOf(chatTurn, {
          ...(identity ? { identity } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(serverPrincipal ? { serverPrincipal } : {}),
        });
        return chat.ok ? { chatId: chat.chatId, agentPath: chat.agentPath } : undefined;
      },
      agentTurnHold: (agentPath, chat) => {
        const ceiling = chat
          ? markedBoundOf(chat.chatId, undefined)
          : markedBoundOf(undefined, agentPath);
        return {
          ...(ceiling !== undefined ? { ceiling } : {}),
          marked: chat
            ? sendingChatHolds(chat.chatId, lastTurnLevelOf(chat.chatId) !== undefined, agentPath)
            : carriedHoldOf(undefined, agentPath).carriedMarks !== undefined,
        };
      },
      staysOn: chatStaysOnNow,
      describeChat: async (sessionId) => {
        const agentPath = await runtimeRegistry.getSessionAgentPath(sessionId);
        return {
          bound: (await runtimeRegistry.resolveSessionRuntime(sessionId)).bound,
          ...(agentPath ? { agentPath } : {}),
        };
      },
      replySoFar: ({ sessionId, runtimeTurnRef }) => {
        const turn = peekProjector(sessionId)?.peekInProgressTurn() ?? [];
        // A turn is named by the place of its first event, as its run records it.
        if (runtimeTurnRef === null || turn[0]?.seq !== runtimeTurnRef) return '';
        return turn.map((event) => (event.type === 'text_delta' ? event.text : '')).join('');
      },
      chatHistory: (sessionId) => chatHistoryOf(sessionId),
      sentIdOf: runtimeMessageIdFor,
      fenceReply: (from, text) =>
        renderChatMessage(
          {
            agentName: (from.agentId ? mesh()?.get(from.agentId)?.name : undefined) ?? 'an agent',
            agentId: from.agentId,
            chatId: from.chatId,
            chatTitle: null,
          },
          'report',
          text
        ).text,
      holdsOutsideWords: chatHoldsOutsideText,
      markChatRead: (reader, chatId) =>
        markCallerTurnWithSources(
          { sessionId: reader.chatId, identity: { agentPath: reader.agentPath } },
          chatReadSources(chatId),
          'runs.get'
        ),
    },
  };
  // The run stream's route reads the same deps (spec `send-to-an-agent` §9.2).
  setRunStreamDeps(built.directSendDeps);
  return built;
}

/**
 * Whether a direct send's caller no longer holds (§8.6): a program whose key
 * was revoked, disabled or expired. The run record asks it only of
 * `direct-send` runs, at admission and when a queue row drains.
 *
 * @param db - The machine store, which holds the sends and the keys.
 */
export function directSendCallerRevoked(db: Db): (run: TurnRun) => boolean {
  const store = new AgentSendStore(db);
  return (run) => {
    const key = store.ofRun(run.id)?.caller.key;
    if (!key?.startsWith('program:')) return false;
    const keyId = key.slice('program:'.length);
    return !liveProgramIds(db, [keyId]).has(keyId);
  };
}
