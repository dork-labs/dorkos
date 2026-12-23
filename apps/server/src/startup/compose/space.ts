/**
 * Space-side startup steps (spec `computer-side-starts-alone` §7.1, I6): the
 * space side's own wiring and its implementations of the ports the computer
 * side reads, composed by `index.ts` `start()` and by `harness-boot.ts`
 * instead of each keeping its own copy.
 *
 * `registerComputerRuntime` and `startup/computer-agent.ts` stay on the full
 * server's path too (they need Mesh for the sealed VM's agent); they still run
 * inside the runtimes step, which the computer entry (C23) does not compose.
 *
 * @module startup/compose/space
 */
import type { Db } from '@dorkos/db';
import { initClaudeAccountApplier } from '../../services/core/operator/config-patch.js';
import { wireComputerAsks } from '../computer-asks.js';
import { wireAgentFacts } from '../agent-facts.js';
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
 * which room turn a chat is in from the trigger's own record (§5.11).
 */
export function wireSpacePorts(): void {
  wireComputerAsks();
  wireAgentFacts();
  wirePersonGate();
  wireComputerOwner();
  setSeatRoomTurnReader((sessionId) => uiTurnFacts.read(sessionId).roomTurn);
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
