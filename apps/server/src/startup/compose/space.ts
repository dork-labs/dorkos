/**
 * Space-side startup steps (spec `computer-side-starts-alone` §7.1, I6): the
 * space side's own wiring and its implementations of the ports the computer
 * side reads, composed by `index.ts` `start()` and by `harness-boot.ts`
 * instead of each keeping its own copy.
 *
 * `registerComputerRuntime` and `startup/computer-agent.ts` stay on the full
 * server's path too (they need Mesh for the sealed VM's agent), but the shared
 * runtimes step no longer imports them (C21): `registerHostRuntimes` below is
 * handed to it as a hook, which it calls at the same point as before, between
 * the DorkOS runtime and the default-runtime apply, before the session-list
 * broadcaster subscribes. The computer entry (C23) leaves the hook out.
 *
 * @module startup/compose/space
 */
import { agentPauses, agents, eq, type Db } from '@dorkos/db';
import { agentPause } from '../../services/mesh/pause/agent-pause.js';
import { setTurnHeldSink, type PauseEntry } from '../../services/session/turn-port/index.js';
import { initClaudeAccountApplier } from '../../services/core/operator/config-patch.js';
import type { MeshCore } from '@dorkos/mesh';
import { wireComputerAsks } from '../computer-asks.js';
import { registerComputerRuntime } from '../computers.js';
import type { SessionAttachmentStore } from '../../services/session/attachments/index.js';
import { watchPlacedAgentChanges } from '../space-computers.js';
import { wireAgentFacts, wireAgentHomes, wireGitGuardRoots } from '../agent-facts.js';
import { setAccountProjects } from '@dorkos/shared/account-projects';
import { projectRegistry } from '../../services/projects/project-registry.js';
// Loaded so the rooms store hands the computer a seat's required launch before any database opens.
import '../../services/rooms/reseat/required-launch-store.js';
import { packageHasher } from '../../services/workspace/package-hash.js';
import { setPackageHasher } from '../../services/marketplace/lib/content-hash.js';
import { readTreeDisclosures } from '../../services/core/agent-templates/tree-disclosures.js';
import { setTreeReader } from '../../services/workspace/tree-reader.js';
import { setRoomWorktreeManager } from '../../services/rooms/index.js';
import type { RoomWorktreeManager } from '../../services/rooms/repo/index.js';
import { setAgentSessionSources } from '../../services/session/index.js';
import { roomWorktreesOfAgent } from '../../services/runtimes/claude-code/migrate-room-transcripts.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { markRunsShutdown } from '../../services/runs/index.js';
import { stopAgentMessageServices } from '../stop-agent-messages.js';
import { wirePersonGate } from '../person-gate.js';
import { wireComputerOwner } from '../steps/computer-owner.js';
import { wireMemberDirectory } from '../member-directory.js';
import { foldAgentIdsOnBoot } from '../steps/boot-upgrades/fold-agent-ids.js';
import { setSeatRoomTurnReader } from '../../services/rooms/seat/seat-room-turn.js';
import { uiTurnFacts } from '../../services/session/index.js';
import type { ServerRefs } from '../server-refs.js';
import type { ComputerRulesInputs } from './computer-rules.js';

/**
 * Hand the computer side the space side's ports. With the settings open, the
 * computer side's consent cards and standing decisions go through the space
 * side, before any turn launches or any folder is pinned (§5.7); so do the
 * agent facts it reads (§5.3). Its checks about a person (the socket gate, the
 * network level, sign-out closing what a sign-in held open) are the front
 * door's, handed in before anything is served (§7.5), and so is who owns this
 * computer (spec `member-checks` §9.1). The rooms' browser-seat write reads
 * which room turn a chat is in from the trigger's own record (§5.11). The git
 * kill switch's extra folders and the account rules' project list go with them.
 *
 * @param dorkHome - The resolved DorkOS data directory.
 */
export function wireSpacePorts(dorkHome: string): void {
  wireComputerAsks();
  wireGitGuardRoots(dorkHome);
  wireAgentFacts();
  setAccountProjects(projectRegistry);
  // The space asks this computer's package hash through its port (C23b part 2b).
  setPackageHasher(packageHasher);
  // What a cloned workspace brings is read by the space's rules (`workspace/tree-reader.ts`).
  setTreeReader(readTreeDisclosures);
  wirePersonGate();
  wireComputerOwner();
  setSeatRoomTurnReader((sessionId) => uiTurnFacts.read(sessionId).roomTurn);
}

/**
 * Register the runtimes only the full server has: the computer runtime, whose
 * sealed VM's agent lives in Mesh. Handed to the runtimes step as its
 * `registerHostRuntimes` hook (`startup/runtimes.ts`), which calls it after the
 * DorkOS runtime and before the configured default applies.
 *
 * @param dorkHome - The resolved DorkOS data directory.
 * @param attachments - Where images a turn produces are kept.
 */
export function registerHostRuntimes(
  dorkHome: string,
  attachments: SessionAttachmentStore
): Promise<void> {
  return registerComputerRuntime(dorkHome, attachments);
}

/**
 * Wire what runs after a Claude account change lands. Only a server process
 * wires it (spec `claude-code-accounts` D5, DOR-1247): the same write from
 * `dorkos config set` has no registry to re-derive and no client to tell, so
 * an unwired write says so instead of claiming an apply that never happened.
 *
 * @param onAccountChanged - The computer's half (`computer.ts` `onClaudeAccountChanged`).
 */
export function wireClaudeAccountApplier(onAccountChanged: () => void): void {
  initClaudeAccountApplier(onAccountChanged);
}

/**
 * Fold the old agent ids, before anything reads an agent id: rows first, then
 * what is on disk (DOR-5604).
 *
 * @param refs - The server's live references, or `undefined` in the harness.
 * @param built - The database and the data directory.
 * @returns What the fold moved, took over or could not fold.
 */
export function foldAgentIds(
  refs: ServerRefs | undefined,
  built: { db: Db; dorkHome: string }
): ReturnType<typeof foldAgentIdsOnBoot> {
  return foldAgentIdsOnBoot(refs, built);
}

/**
 * Fill the member directory the rooms ask who a caller is (DOR-5334). An empty
 * slot answers every caller "not a member", so it is filled before the rooms.
 */
export function wireMembers(): void {
  wireMemberDirectory();
}

/**
 * Hand the computer side what room turns and the agent conversation list read,
 * from the rooms step at the point it built them, in the order it set them:
 * the room worktree manager, the agent homes and facts, then where else an
 * agent's conversations are.
 *
 * @param refs - The server's live references; `frozenWorktrees` is set here.
 * @param built - The database, the data directory and the rooms step's worktree manager.
 */
export function wireRoomTurnSources(
  refs: ServerRefs,
  built: { db: Db; dorkHome: string; roomWorktrees: RoomWorktreeManager }
): void {
  // Every room turn in a room with files is granted its agent's copy through
  // this manager before its context is built (`room-turn-place.ts`, spec
  // `agent-home-desk` §5.1).
  setRoomWorktreeManager(built.roomWorktrees);
  // Which folders are agent homes, which agent a chat is, and every agent's
  // facts, off the live registry (spec `agent-home-desk` §3.1,
  // `computer-side-starts-alone` §5.3).
  wireAgentHomes(refs, built.db, built.dorkHome);
  // Where else an agent's conversations are: session storage is derived per
  // working directory (ADR-0310), and room turns stood in their agent's copy of
  // the room's files until spec `agent-home-desk` moved them home. Claude Code's
  // transcripts are moved home at startup (the rooms step); Codex lists by the
  // folder a thread was first seen in and OpenCode cannot move a session, so the
  // folders those turns stood in stay scanned — a FROZEN list, read once at
  // startup and never grown, because no turn stands in a room's copy any more (§8.1).
  refs.frozenWorktrees = [];
  setAgentSessionSources({
    extraDirs: (agentPath) =>
      Promise.resolve(roomWorktreesOfAgent(refs.frozenWorktrees, agentPath)),
    boundSessionIds: (agentPath) =>
      Promise.resolve(runtimeRegistry.listSessionIdsForAgentPath(agentPath)),
  });
}

/**
 * Stop messaging at shutdown, while SQLite is still open: the space side's
 * rooms, chat messages and agent sends, then every turn still running ends
 * `shutdown` on its run, last, even when an earlier stop throws.
 */
export function stopAgentMessages(): void {
  stopAgentMessageServices(markRunsShutdown);
}

/**
 * What the computer's permission gate reads, from today's sources: Mesh for an
 * agent's folder and the composed capability registry, each read at call time.
 * C16 replaces this with the rules object (spec §5.2).
 *
 * @param refs - The server's live references; Mesh and the registry are read lazily.
 */
export function computerRulesInputs(refs: ServerRefs): ComputerRulesInputs {
  return {
    agentIdAt: (agentPath) =>
      refs.meshCore?.listWithPaths().find((a) => a.projectPath === agentPath)?.id,
    capabilityRegistry: () => refs.capabilityRegistry,
  };
}

/**
 * Every pause in force, read from the space's `agent_pauses` and its agents,
 * for the computer's pause set at boot (spec `computer-side-starts-alone` §5.6,
 * Security condition 2: fail closed, before any runtime or dispatcher starts).
 * A pause whose agent is gone has no home to match a turn against and is left out.
 *
 * @param db - The consolidated database.
 */
export function pauseEntries(db: Db): PauseEntry[] {
  return db
    .select({
      agentId: agentPauses.agentId,
      pausedAt: agentPauses.pausedAt,
      name: agents.name,
      displayName: agents.displayName,
      home: agents.projectPath,
    })
    .from(agentPauses)
    .innerJoin(agents, eq(agents.id, agentPauses.agentId))
    .all()
    .map((row) => ({
      agentId: row.agentId,
      name: row.displayName || row.name,
      pausedAt: row.pausedAt,
      home: row.home,
    }));
}

/**
 * Take the computer's `turn_held` records on the space side: the pause service
 * stamps each from its own run record and writes the audit row (Security Must 2).
 */
export function wireTurnHeld(): void {
  setTurnHeldSink((held) => agentPause()?.recordHeldFromComputer(held));
}

/**
 * Follow agent changes on the space side: a placed agent's new facts reach its
 * computer (W11), and a paused agent that moved folder is held at its new home
 * too. The computer matches a pause by home, so after any agent change the
 * space hands it its pauses again, read fresh from its own records (C17).
 *
 * @param mesh - Mesh, when it is running.
 * @param refillPauses - Hands the computer the space's pauses in force.
 */
export function watchAgentChanges(
  mesh: Pick<MeshCore, 'onAgentsChanged' | 'get'> | undefined,
  refillPauses: () => void
): void {
  watchPlacedAgentChanges(mesh);
  mesh?.onAgentsChanged((change) => {
    if (change.kind !== 'removed') refillPauses();
  });
}
