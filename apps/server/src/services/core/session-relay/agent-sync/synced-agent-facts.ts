/**
 * An agent computer's own answers about its agents (spec
 * `space-computer-contract` §5.5 and §7.1, step W20 S4a): the agent facts port
 * over the copies its home synced here and the folders this computer chose.
 *
 * - **Whose folder is this?** Every folder an agent works in lives under the
 *   one this computer keeps for it, so a folder belongs to the agent it is
 *   under, however it is spelled. One under an agent the home no longer places
 *   here is refused, never read as nobody's.
 * - **Which agent is this home?** A home is known by the path this computer
 *   chose for it, never by where that path leads: an agent could swap its own
 *   home for a link to another's. One that leads out of its agent's own folder
 *   is refused.
 * - **Who is this agent?** Its name, persona, `SOUL.md` and `NOPE.md` come from
 *   the synced copy, never from its own folder, which the agent can write. A
 *   copy that cannot be read is an error, never an agent with no `NOPE.md`.
 * - **The copy is a record, never a permission.** Nothing here says what an
 *   agent may do: that rides only the signed rules copy.
 * - **A turn's prompt text** is what the home sent with its start
 *   (`start-prompts.ts`).
 * - **What this computer does not have** is answered as none: no package
 *   installed by DorkOS, no key, no token for DorkOS's own CLI, no git run by
 *   DorkOS itself.
 *
 * @module services/core/session-relay/agent-sync/synced-agent-facts
 */
import path from 'node:path';
import { decodeTime } from 'ulidx';
import { AGENT_BROWSER_STATE_SEGMENTS } from '@dorkos/shared/agent-browser';
import {
  UNWIRED_AGENT_FACTS,
  type AgentFacts,
  type AgentFactsPort,
  type AgentHome,
  type HomeIdentityReader,
  type HomeResolution,
} from '@dorkos/shared/agent-facts';
import { AgentManifestSchema } from '@dorkos/shared/mesh-schemas';
import type { AgentsSyncFactsPut } from '@dorkos/shared/wire/agents';
import type { AgentSyncServer, PlacedAgent } from './agent-sync-server.js';
import { pathBelow, realDirOf } from '../runner-lease/real-dir.js';

/** The facts a turn's start carried, as the port reads them. */
type PromptFacts = Pick<
  AgentFactsPort,
  'promptFacts' | 'memorySnapshot' | 'memoryNotesLine' | 'renderDocEvents' | 'unmarkedTurnClause'
>;

/** What the answers are read from. */
export interface SyncedAgentFactsDeps {
  /** The synced copies and the folders chosen for them. */
  agents: Pick<AgentSyncServer, 'placed' | 'copyOf' | 'agentsDir'>;
  /** The agent a chat of this boot runs as, as its signed copies name it. */
  agentOfChat(sessionId: string): string | undefined;
  /** The folder a chat works in, when known. */
  cwdOf(sessionId: string): string | undefined;
  /** The folder rooms keep their files in: no agent ever works there. */
  roomsDir: string;
  /** What each turn's start carried for its prompt. */
  prompts: PromptFacts;
}

/** An agent computer's agents, as its entry hands them to turn code. */
export interface SyncedAgents {
  /** Each agent's home by its id. */
  agents: {
    getProjectPath(agentId: string): string | undefined;
    listWithPaths(): { id: string; name: string; projectPath: string }[];
  };
  /** The agent facts port. */
  agentFacts: AgentFactsPort;
  /** Who an agent is, read from its synced copy. */
  identity: HomeIdentityReader;
}

/** When an agent's id was minted: the time its ULID carries. */
function mintedAt(agentId: string): string {
  try {
    return new Date(decodeTime(agentId)).toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

/** The manifest turn code reads, from the few fields that crossed. */
function manifestOf(put: AgentsSyncFactsPut): ReturnType<HomeIdentityReader['manifest']> {
  return AgentManifestSchema.parseAsync({
    ...put.manifest,
    registeredAt: mintedAt(put.agentId),
    registeredBy: 'home',
  });
}

/**
 * Answer for this computer's agents from what its home synced here.
 *
 * @param deps - See {@link SyncedAgentFactsDeps}.
 */
export function syncedAgentFacts(deps: SyncedAgentFactsDeps): SyncedAgents {
  const { agents, prompts } = deps;
  const byId = (agentId: string) => agents.placed().find((agent) => agent.id === agentId);
  /** The first folder below the agents' own, which is an agent's id, on the way to a real path. */
  const rootIdOf = (real: string | null): string | undefined => {
    const root = realDirOf(agents.agentsDir());
    if (real === null || root === null) return undefined;
    return pathBelow(root, real)?.split(path.sep)[0];
  };
  const byHome = (home: string): PlacedAgent | undefined => {
    const at = path.resolve(home);
    const agent = agents.placed().find(({ homePath }) => path.resolve(homePath) === at);
    return agent && rootIdOf(realDirOf(agent.homePath)) === agent.id ? agent : undefined;
  };

  /** The agent a folder is under, with no turn to ask about. */
  const ownerOf = (dir: string): HomeResolution => {
    const at = realDirOf(dir);
    const id = rootIdOf(at);
    // A folder that leads nowhere known may be any agent's.
    if (id === undefined && at !== null) return { kind: 'none' };
    const agent = id === undefined ? undefined : byId(id);
    if (!agent) return { kind: 'refused', reason: 'unregistered-owner' };
    const exact = at === realDirOf(agent.homePath);
    return {
      kind: 'home',
      home: agent.homePath as AgentHome,
      via: exact ? 'exact' : 'managed-workspace',
    };
  };

  const home = (dir: string | undefined, forAgent?: string): HomeResolution => {
    const found: HomeResolution = dir ? ownerOf(dir) : { kind: 'none' };
    if (forAgent === undefined || found.kind === 'refused') return found;
    const agent = byHome(forAgent);
    if (found.kind === 'home')
      return found.home === agent?.homePath
        ? found
        : { kind: 'refused', reason: 'not-the-turns-agent' };
    return agent
      ? { kind: 'home', home: agent.homePath as AgentHome, via: 'turn-agent' }
      : { kind: 'refused', reason: 'unregistered-owner' };
  };

  const factsOf = async (agent: PlacedAgent): Promise<AgentFacts | null> => {
    const put = await agents.copyOf(agent.id);
    if (!put) return null;
    return {
      op: 'agents.sync',
      agentId: agent.id,
      manifest: { ...put.manifest },
      files: put.files.map(({ name, text }) => ({ name, text })),
      packages: put.packages.map(({ name, version }) => ({ name, version })),
      home: agent.homePath as AgentHome,
      desks: [agent.deskPath],
      authorId: put.authorId,
    };
  };
  const copyAt = async (at: AgentHome): Promise<AgentsSyncFactsPut | undefined> => {
    const agent = byHome(at);
    if (!agent) return undefined;
    const put = await agents.copyOf(agent.id);
    if (!put) throw new Error('The copy of this agent’s facts can’t be read');
    return put;
  };

  return {
    agents: {
      getProjectPath: (agentId) => byId(agentId)?.homePath,
      listWithPaths: () =>
        agents.placed().map(({ id, name, homePath }) => ({
          id,
          name: name ?? id,
          projectPath: homePath,
        })),
    },
    agentFacts: {
      ...UNWIRED_AGENT_FACTS,
      promptFacts: () => prompts.promptFacts(),
      memorySnapshot: (agentId, at) => prompts.memorySnapshot(agentId, at),
      memoryNotesLine: (agentId, at) => prompts.memoryNotesLine(agentId, at),
      renderDocEvents: (context) => prompts.renderDocEvents(context),
      unmarkedTurnClause: () => prompts.unmarkedTurnClause(),
      get: async (agentId) => {
        const agent = byId(agentId);
        return agent ? factsOf(agent) : null;
      },
      list: async () =>
        (await Promise.all(agents.placed().map(factsOf))).filter((facts) => facts !== null),
      ofChat: async (sessionId) => {
        const agentId = deps.agentOfChat(sessionId);
        return agentId === undefined ? undefined : byId(agentId)?.homePath;
      },
      folderOfChat: (sessionId) => deps.cwdOf(sessionId),
      home,
      insideRoomsDir: (dir) => {
        const [rooms, at] = [realDirOf(deps.roomsDir), realDirOf(dir)];
        return rooms === null || at === null || pathBelow(rooms, at) !== undefined;
      },
      // No folder here is shared, so an agent works only under its own, however its desk was bound.
      deskRefusal: (forAgent, cwd) => {
        const found = ownerOf(cwd);
        if (found.kind === 'home' && found.home === byHome(forAgent)?.homePath) return null;
        const dir = path.resolve(cwd);
        return {
          message:
            `"${dir}" is not this agent's own folder on this computer, so the turn was not ` +
            `started. Check where this agent is set to work.`,
          cwd: dir,
          forAgent,
        };
      },
      describeAgent: async (agentPath) => {
        const agent = byHome(agentPath);
        return (
          agent && {
            agentPath: agent.homePath,
            displayName: agent.name ?? agent.id,
            createdAt: mintedAt(agent.id),
          }
        );
      },
      // No browser server crosses with an agent, so none has a saved session to speak of.
      agentBrowserGap: () => null,
      agentBrowserNotice: () => '',
      agentBrowserStateFile: (dorkHome) => path.join(dorkHome, ...AGENT_BROWSER_STATE_SEGMENTS),
      // DorkOS installs no package on this computer yet.
      consentedGlobalPackages: async () => [],
      packageSources: async () => [],
      cachedPackageNames: async () => null,
      projectInstalls: async () => [],
    },
    identity: {
      manifest: async (at) => {
        const put = await copyAt(at);
        return put ? manifestOf(put) : null;
      },
      file: async (at, name) =>
        (await copyAt(at))?.files.find((file) => file.name === name)?.text ?? null,
    },
  };
}
