/**
 * The agents' pieces the wire suite runs on (spec `space-computer-contract`
 * §5.5, step W11): the home's real `AgentSync` over the real placements in a
 * fresh database, applying each status its real `HomeComputers` takes, and a
 * computer's real `AgentSyncServer` over a fresh data folder.
 *
 * Each agent's manifest on the home carries fields that must never cross
 * (permissions, an account, MCP servers), so every case also proves the allow
 * list end to end.
 *
 * The home also keeps its real launch facts on the case's steady clock, and a
 * computer given runtimes names `agents.sync.launch` and reads them, as its
 * status does (W11 PR2). A computer restarted on the same disk reads its
 * copies back before it dials.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  WIRE_COMPUTER_ID,
  type WireAgentFacts,
  type WireAgentsChannel,
  type WireAgentsComputer,
  type WireAgentsHome,
  type WireComputerRuntimes,
} from '@dorkos/test-utils/wire-conformance';
import { PlacementSync } from '../../../space-computers/placement-sync.js';
import { SpaceComputerStore } from '../../../space-computers/record-store.js';
import { AgentSyncServer } from '../../session-relay/agent-sync/agent-sync-server.js';
import { AgentSync, type AgentSyncChannel } from '../agent-sync/agent-sync.js';
import { LaunchReports } from '../agent-sync/launch-facts.js';
import type { HomeComputers } from '../computer-status/home-computers.js';

/** One home's database and its two computers' records, kept across its restarts. */
interface HomeDisk {
  readonly placements: PlacementSync;
  readonly host: string;
  readonly elsewhere: string;
  readonly pathWrites: Map<string, number>;
}

const disks = new WeakMap<object, HomeDisk>();

/** The home's database on `disk`: made once, then the same after a restart. */
function diskOf(disk: object): HomeDisk {
  const found = disks.get(disk);
  if (found) return found;
  const db = createTestDb();
  const store = new SpaceComputerStore(db);
  const linked = (channelId: string) =>
    store.createLinked({
      channelComputerId: channelId,
      name: channelId,
      kind: 'added',
      cloudComputerId: null,
      linkedBy: null,
      made: 'linked',
    }).id;
  const made: HomeDisk = {
    placements: new PlacementSync(db),
    host: linked(WIRE_COMPUTER_ID),
    elsewhere: linked('computer-2'),
    pathWrites: new Map(),
  };
  disks.set(disk, made);
  return made;
}

/** The home's sync over the database on `disk`, applying each status `home` takes. */
export function agentsHome(
  disk: object,
  home: HomeComputers,
  channel: () => WireAgentsChannel | null,
  facts: (agentId: string) => WireAgentFacts | null
): WireAgentsHome {
  const { placements, host, elsewhere, pathWrites } = diskOf(disk);
  const counted: PlacementSync = Object.assign(Object.create(placements) as PlacementSync, {
    synced: (...args: Parameters<PlacementSync['synced']>) => {
      const wrote = placements.synced(...args);
      if (wrote) pathWrites.set(args[1], (pathWrites.get(args[1]) ?? 0) + 1);
      return wrote;
    },
  });
  const ports = {
    placements: counted,
    hostOf: (computerId: string) => (computerId === WIRE_COMPUTER_ID ? host : null),
    channelOf: (hostId: string) => (hostId === host ? WIRE_COMPUTER_ID : null),
    channel: () => channel() as AgentSyncChannel | null,
    leaving: () => false,
    reported: (computerId: string) => home.reports.latest(computerId)?.runs ?? null,
  };
  // The home's launch facts, on the case's steady clock (W11 PR2).
  const launch = new LaunchReports({ ...ports, steady: () => home.clock.steady() });
  const sync = new AgentSync({
    ...ports,
    launch,
    facts: async (agentId) => {
      const one = facts(agentId);
      if (!one) return null;
      return {
        // What must never cross sits beside what does.
        manifest: {
          id: agentId,
          name: one.name,
          runtime: one.runtime ?? 'claude-code',
          permissions: { level: 'full' },
          account: 'work',
          mcpServers: [{ name: 'files' }],
        },
        files: one.soul === undefined ? [] : [{ name: 'SOUL.md', text: one.soul }],
        packages: [],
        authorId: null,
      };
    },
  });
  home.onReport((computerId) => sync.reportApplied(computerId));
  return {
    place: (agentId) => placements.place(agentId, host),
    placeElsewhere: (agentId) => placements.place(agentId, elsewhere),
    changed: (agentId) => sync.agentChanged(agentId),
    sync: (agentId) => sync.sync(host, agentId),
    remove: (agentId) => sync.remove(host, agentId),
    placement: (agentId) => placements.placement(agentId),
    pathWrites: (agentId) => pathWrites.get(agentId) ?? 0,
    claim: (agentId) => sync.claim(host, { agentId }).agentId,
    launch: (agentId) => launch.of(host, agentId),
  };
}

/** The folder every computer process's data folder is made in; the suite removes it. */
export const COPIES_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-wire-copies-'));

/** One computer's data folder and runtimes, kept across its process restarts. */
interface ComputerDisk {
  readonly dorkHome: string;
  readonly writes: Map<string, number>;
  /** Its runtimes, when the case gave some (W11 PR2). */
  runtimes: WireComputerRuntimes | null;
}

/** A computer process's copies over `disk`, counting each copy written there. */
function computerOn(disk: ComputerDisk): WireAgentsComputer & { server: AgentSyncServer } {
  const server = new AgentSyncServer(
    () => disk.dorkHome,
    async (file, text) => {
      const agentId = path.basename(file, '.json');
      disk.writes.set(agentId, (disk.writes.get(agentId) ?? 0) + 1);
      await writeFileAtomic(file, text, { mode: 0o600 });
    }
  );
  // The same source the computer's status names its runtimes from.
  if (disk.runtimes) {
    server.useRuntimes({
      registered: () => disk.runtimes?.registered ?? [],
      defaultType: () => disk.runtimes?.defaultType ?? '',
    });
  }
  return {
    server,
    features: () => server.features(),
    handle: (frame, emit, launch) => server.handle(frame, emit, launch),
    facts: () => server.facts(),
    writes: (agentId) => disk.writes.get(agentId) ?? 0,
    runtimes: () => disk.runtimes?.registered ?? null,
    setRuntimes: (registered) => {
      if (disk.runtimes) disk.runtimes = { ...disk.runtimes, registered };
    },
    restart: async () => {
      const next = computerOn(disk);
      await next.server.load();
      return next;
    },
  };
}

/**
 * A computer process's copies, over a fresh data folder, counting each copy
 * it writes, and reading `runtimes` for the launch facts when given.
 *
 * @param runtimes - The computer's runtimes (W11 PR2); none, it names no launch facts.
 */
export function agentsComputer(runtimes?: WireComputerRuntimes): WireAgentsComputer {
  const dorkHome = fs.mkdtempSync(path.join(COPIES_ROOT, 'computer-'));
  return computerOn({ dorkHome, writes: new Map(), runtimes: runtimes ?? null });
}
