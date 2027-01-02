/**
 * The space side as the computer entry sees it, from fixtures (spec
 * `computer-side-starts-alone` §7.3, §8): it implements the ports
 * `ComputerSpacePorts` names and nothing else, and imports no space-side
 * file, so E1 proves the entry runs a turn with no space code behind it.
 *
 * What it records is what reached the space side: every run fact and record
 * the computer reported, every bearer the listener asked it to resolve, and
 * every tool server it was asked to build.
 *
 * @module startup/compose/__tests__/space-double
 */
import { ulid } from 'ulidx';
import { UNWIRED_AGENT_FACTS, type AgentHome } from '@dorkos/shared/agent-facts';
import type { RunFact } from '@dorkos/shared/turn-port';
import { UNWIRED_COMPUTER_ASKS } from '@dorkos/shared/computer-asks';
import { USER_CONFIG_DEFAULTS } from '@dorkos/shared/config-schema';
import { TURN_RULES_LABEL } from '@dorkos/shared/turn-rules';
import type { ComputerSpacePorts } from '../../../computer-entry.js';

/** One made-up agent, at home in a folder the test made. */
export interface DoubleAgent {
  id: string;
  name: string;
  home: string;
}

/** The double, and what reached it. */
export interface SpaceDouble {
  /** The ports, as `startComputer` takes them. */
  ports: ComputerSpacePorts;
  /** Every run fact the computer reported, in order. */
  facts: RunFact[];
  /** Every record the computer reported, in order. */
  records: unknown[];
  /** Every bearer the connector listener asked the space side to resolve. */
  resolved: string[];
  /** Every tool server the listener asked for, by the bearer it was for. */
  toolServers: string[];
  /** Resolves when a run reports that it ended. */
  turnEnded(runId: string): Promise<RunFact>;
}

const nothing = (): void => undefined;

/** How long the double's rules objects last before the holder renews them. */
const DOUBLE_RULES_LEASE_MS = 60_000;

/** The bearer the double knows, and the one turn it stands for. */
export const DOUBLE_BEARER = 'double-bearer-for-one-turn';

/**
 * Build a space double with one agent and the bearer {@link DOUBLE_BEARER}.
 *
 * @param agent - The agent the space side holds.
 */
export function createSpaceDouble(agent: DoubleAgent): SpaceDouble {
  const facts: RunFact[] = [];
  const records: unknown[] = [];
  const resolved: string[] = [];
  const toolServers: string[] = [];
  const waiting = new Map<string, (fact: RunFact) => void>();
  const ports: ComputerSpacePorts = {
    tools: {
      principals: {
        openTurn: async () => ({ status: 'refused', reason: 'invalid' }) as never,
        resolveToolTurn: async () => {
          throw new Error('The double resolves no tool turn.');
        },
        renew: async () => ({ status: 'refused', reason: 'invalid' }) as never,
        resolve: async ({ bearer }) => {
          resolved.push(bearer);
          return bearer === DOUBLE_BEARER
            ? { status: 'resolved', principal: { bearer } as never }
            : { status: 'refused', reason: 'invalid' };
        },
        revoke: async () => undefined,
      },
      // The holds on a tool call live on this side of the port (C8): the
      // double builds no server, so the listener answers with a refusal.
      serverFactory: (principal) => {
        toolServers.push((principal as unknown as { bearer: string }).bearer);
        return null;
      },
      agentServerFactory: (principal) => {
        toolServers.push((principal as unknown as { bearer: string }).bearer);
        return null;
      },
    },
    agents: {
      getProjectPath: (id) => (id === agent.id ? agent.home : undefined),
      listWithPaths: () => [{ id: agent.id, name: agent.name, projectPath: agent.home }],
    },
    // Fail closed everywhere but this one agent's home, which is its desk.
    agentFacts: {
      ...UNWIRED_AGENT_FACTS,
      home: (dir) =>
        dir === agent.home
          ? { kind: 'home', home: agent.home as AgentHome, via: 'exact' }
          : { kind: 'none' },
      insideRoomsDir: () => false,
      deskRefusal: () => null,
      describeAgent: async (agentPath) =>
        agentPath === agent.home ? ({ id: agent.id, name: agent.name } as never) : undefined,
    },
    facts: {
      report: (fact) => {
        facts.push(fact);
        if (fact.kind === 'ended') waiting.get(fact.runId)?.(fact);
      },
      // The space's own bookkeeping of the Mac dispatcher's moments: the double
      // keeps none, beyond answering that a run may start.
      dispatcher: {
        accept: () => ulid(),
        queueRowTaken: () => true,
        handBack: nothing,
        runStarting: () => true,
        liveRunOf: () => undefined,
        stopAsked: () => false,
        anyStopAsked: () => false,
        stopMark: () => 0,
        runOfQueueRow: () => ulid(),
        waiting: nothing,
        launchBegins: () => ({ kind: 'starting' }),
        backInLine: nothing,
        cancel: nothing,
        outcomeUnknownAfterDeadBoot: () => false,
        outcomeUnknown: nothing,
        moveQueued: nothing,
        supersedeRow: nothing,
        landedWithoutTurn: nothing,
        queueRowsLeaving: nothing,
        queueRowMoved: nothing,
        queueReordered: nothing,
        turnEnded: nothing,
        turnActed: nothing,
        pauseCut: nothing,
        rekeyChat: nothing,
        chatCarried: nothing,
        chatGone: nothing,
      },
      record: (record) => {
        records.push(record);
      },
      takes: () => true,
    },
    pauses: () => [],
    // Fail closed: the send's own bound, or the strictest level when it names
    // none; no Full, no standing allow, no git, no desk.
    rules: {
      build: (request) => ({
        label: TURN_RULES_LABEL,
        version: 1,
        computerId: request.computerId,
        agentId: agent.id,
        runId: request.runId,
        sessionId: request.sessionId,
        level: request.permissionCeiling ?? { asks: 'always', reach: 'read' },
        ownBounds: null,
        tier: 'owner',
        marks: { outsider: false, teammate: [] },
        outsideText: { note: false, letThrough: false, chatRead: false },
        tools: { built: false, hidden: [], held: [], blockedAreas: [], blockedNote: '' },
        chosenFull: false,
        unattended: request.unattended,
        areas: {},
        protectedPaths: [],
        roots: [agent.home],
        readFolders: [],
        heldFolders: [],
        nativeAllow: [],
        repoConsent: { allowed: [], refused: [] },
        toolsVersion: null,
        notAfter: Date.now() + DOUBLE_RULES_LEASE_MS,
        mayRunGit: false,
        desk: null,
        devLinks: [],
        trustedPackagePaths: [],
        enabledExtensions: [],
      }),
      leaseMs: DOUBLE_RULES_LEASE_MS,
    },
    // The defaults, read-only: the double takes no config write.
    config: {
      reader: {
        get: (key) => USER_CONFIG_DEFAULTS[key],
        getAll: () => USER_CONFIG_DEFAULTS,
        onChange: () => nothing,
      },
      writer: {
        set: (key) => {
          throw new Error(`The space double takes no config write (${key}).`);
        },
      },
    },
    // Nobody is asked and nothing is recorded.
    asks: UNWIRED_COMPUTER_ASKS,
    // The home knows no chat of this computer's: every answer is the strict one.
    spaceTurns: {
      lastTurnLevel: () => undefined,
      chatRunsAtFull: () => false,
      recordFullAction: nothing,
      recordBrowserMarkRefusal: nothing,
      noteNonBeatMessage: nothing,
      noteTurnWords: nothing,
      ownersCleanSend: { note: nothing, forget: nothing },
      ceilingForCarryOn: () => ({ permissionCeiling: 'runtime-default' }),
      ceilingForAutomaticMove: (_chat, asked) => asked ?? 'runtime-default',
      movedChatRecord: () => ({ lastTurnHeld: true }),
      carryAccountMoveMarks: () => nothing,
      compactionBlocked: async () => true,
      executionDefaults: async () => ({}),
      inheritsLevel: async () => false,
      markOutsideText: nothing,
      toolCalls: {
        actorOf: () => undefined,
        targetOf: () => undefined,
        record: () => true,
        recordTurnEvent: () => true,
      },
      preGateRefusal: () => null,
      canvas: {
        write: () => ({ applied: false, reason: 'The double has no canvas.' }),
        noteRoomWrite: nothing,
        documentOf: () => undefined,
      },
      devLinks: async () => [],
      failedSeats: { record: nothing, refuse: nothing, clear: nothing },
      shellCheckDownSince: () => undefined,
      tellFolderRulesTooLong: nothing,
      recordPackageHooks: () => true,
    },
    // No room, no saved draft, one agent: what a chat's birth and a rekey read.
    turnStartHooks: {
      spinOffObserver: () => undefined,
      carriedStarter: () => null,
      requiredLaunches: {
        open: () => ({ forSession: () => null, hasOwnedAttempt: () => false }),
        forSessionIn: () => null,
        rekeyIn: nothing,
        roomHoldsSessionIn: () => false,
      },
      chatBirthSources: {
        agent: () => undefined,
        sessionHasRoomSeat: () => false,
        roomSeat: () => undefined,
        author: () => undefined,
        chatReceipt: () => undefined,
        draftSource: () => undefined,
        recordDraftSource: () => 0,
        retireDraftSource: () => 0,
        carryConnectionChoices: nothing,
        dropConnectionChoices: nothing,
      },
    },
  };
  return {
    ports,
    facts,
    records,
    resolved,
    toolServers,
    turnEnded: (runId) => {
      const seen = facts.find((f) => f.kind === 'ended' && f.runId === runId);
      if (seen) return Promise.resolve(seen);
      return new Promise((resolve) => waiting.set(runId, resolve));
    },
  };
}
