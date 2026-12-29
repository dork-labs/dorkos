/**
 * The work graph's composition (DOR-5264): what `work-graph.record-pr` and the
 * `chat-turn` caller bar (DOR-3040) read from the rest of the server, the
 * process token port that tells them which chat a token's process runs, the
 * worktrees the workspace service makes for a chat (DOR-5265), the to-dos
 * agents make in a chat (DOR-5266), and each claim and end of one (DOR-4972). All are
 * composed here, at the root, so the work graph, the workspace service, the
 * to-dos and the runtimes import none of the domains they read (the services
 * import boundary, DOR-4924, and the computer wall, spec
 * `computer-side-starts-alone` §4).
 *
 * @module startup/steps/work-graph
 */
import type { MeshCore } from '@dorkos/mesh';
import type { CapabilityDeps } from '../../services/core/capabilities/capability-definition.js';
import {
  forgetTokenChatOf,
  holdTokenChatOf,
} from '../../services/core/agent-identity/agent-token-env.js';
import { sessionAgentById } from '../../services/core/agent-identity/session-agent.js';
import { marksOf } from '../../services/core/turn-power/turn-levels.js';
import { getRunRecord } from '../../services/runs/index.js';
import { setProcessTokenPort } from '../../services/runtimes/shared/references/process-token-port.js';
import {
  PullRequestStateReader,
  type PullRequestStateDeps,
} from '../../services/connectors/pull-request-states/pull-request-states.js';
import { setWorkClaimRecorder } from '../../services/conversations/claims/work-claim-links.js';
import { setProgramClaimRecorder } from '../../services/conversations/claims/program-claim-links.js';
import { peekProjector } from '../../services/session/session-state-projector.js';
import { chatPrincipalFor } from '../../services/runtimes/connectors/chat-principals.js';
import {
  getWorkLinkStore,
  recordChatClaim,
  recordChatTodo,
  recordProgramClaim,
  recordChatWorktree,
} from '../../services/work-graph/index.js';
import { onTodoMadeInChat } from '../../services/todos/index.js';
import { onWorkspaceWorktreeCreated } from '../../services/workspace/index.js';

/**
 * Give the runtimes' process token port its provider: agent identity's
 * token-to-chat map. The runtimes say when a process holding an identity token
 * starts and ends (`services/runtimes/shared/references/process-token-port.ts`)
 * and agent identity decides which chat that token then names. C18 (DOR-5278)
 * replaces the provider wired here with its per-run token.
 */
export function wireProcessTokenPort(): void {
  setProcessTokenPort({ processStarted: holdTokenChatOf, processEnded: forgetTokenChatOf });
}

/**
 * Record each worktree the workspace service makes for a chat as the chat
 * `opened` it and its branch (DOR-5265).
 *
 * @returns A function that stops recording them.
 */
export function wireWorktreeLinks(): () => void {
  return onWorkspaceWorktreeCreated(recordChatWorktree);
}

/**
 * Record each to-do or promise an agent makes from a chat's turn as the chat
 * `produced` it (DOR-5266).
 *
 * @returns A function that stops recording them.
 */
export function wireTodoLinks(): () => void {
  return onTodoMadeInChat(recordChatTodo);
}

/**
 * Record each claim, and each end of one, as the chat `claims` or `released`
 * the ticket or pull request (DOR-4972), and each program's claim and end the
 * same way from the program (DOR-5463), inside the claim's own transaction.
 *
 * @returns A function that stops recording them.
 */
export function wireClaimLinks(): () => void {
  const stopChats = setWorkClaimRecorder(recordChatClaim);
  const stopPrograms = setProgramClaimRecorder(recordProgramClaim);
  return () => {
    stopChats();
    stopPrograms();
  };
}

/**
 * What the chat-turn check reads, over the live server: the run record, the
 * chat's projector and the chat's recorded agent. `work-graph.record-pr` and
 * the `chat-turn` caller bar both run it (DOR-5264, DOR-3040), and
 * `work-graph.record-pr` reads the link store and the running turn's marks
 * besides. Every read happens at call time.
 *
 * The agent-shell connector doors read the same chat check, and the live turn's own connector
 * principal for the chat it resolved (`agentShellPrincipals`, DOR-5645): the one place that
 * principal lookup is handed to the registry.
 *
 * @param meshCore - The agent registry, read at call time since it starts later in boot.
 * @returns The `chatTurnDeps`, `workGraphDeps` and `agentShellPrincipals` the capability registry
 *   is composed with.
 */
export function chatTurnCapabilityDeps(
  meshCore: () => MeshCore | undefined
): Required<Pick<CapabilityDeps, 'chatTurnDeps' | 'workGraphDeps' | 'agentShellPrincipals'>> {
  const chatTurnDeps: NonNullable<CapabilityDeps['chatTurnDeps']> = {
    agentIdForPath: (agentPath) => meshCore()?.getByPath(agentPath)?.id,
    resolveChat: (chatId) => getWorkLinkStore()?.resolveRekey(chatId) ?? chatId,
    liveRun: (chatId) => {
      const run = getRunRecord()?.store.liveRunOf(chatId);
      return run ? { agentId: run.agentId } : undefined;
    },
    projectorBusy: (chatId) => {
      const lifecycle = peekProjector(chatId)?.getStatus().lifecycle;
      return lifecycle === 'streaming' || lifecycle === 'blocked';
    },
    chatAgentPath: sessionAgentById,
  };
  return {
    chatTurnDeps,
    workGraphDeps: { ...chatTurnDeps, store: getWorkLinkStore, marksOf },
    agentShellPrincipals: { forChat: chatPrincipalFor },
  };
}

/**
 * What tells the app's lists whether their pull requests are open, merged or closed (DOR-5458):
 * the connectors' own read path, held to the pull requests the work graph links.
 *
 * @param reads - The connector authorization, broker and database.
 * @param meshCore - The agent registry, read at call time since it starts later in boot.
 */
export function pullRequestStatesFor(
  reads: Pick<PullRequestStateDeps, 'authorization' | 'broker' | 'db'>,
  meshCore: () => MeshCore | undefined
): PullRequestStateReader {
  return new PullRequestStateReader({
    ...reads,
    agentIds: () => (meshCore()?.list() ?? []).map((agent) => agent.id),
    agentOfChat: async (chatId) => {
      const agentPath = await sessionAgentById(chatId);
      return agentPath === undefined ? undefined : meshCore()?.getByPath(agentPath)?.id;
    },
    isLinked: (ref) => (getWorkLinkStore()?.to({ kind: 'pr', id: ref }).length ?? 0) > 0,
  });
}
