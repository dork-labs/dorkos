/**
 * The agents' pieces the wire suite runs on (spec `space-computer-contract`
 * §5.5, step W11): the home's real `AgentSync` over the real placements in a
 * fresh database, applying each status its real `HomeComputers` takes, and a
 * computer's real `AgentSyncServer` over a fresh data folder.
 *
 * Each agent's manifest on the home carries fields that must never cross
 * (permissions, an account, MCP servers), so every case also proves the allow
 * list end to end.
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
} from '@dorkos/test-utils/wire-conformance';
import { PlacementSync } from '../../../space-computers/placement-sync.js';
import { SpaceComputerStore } from '../../../space-computers/record-store.js';
import { AgentSyncServer } from '../../session-relay/agent-sync/agent-sync-server.js';
import { AgentSync, type AgentSyncChannel } from '../agent-sync/agent-sync.js';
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
  const sync = new AgentSync({
    placements: counted,
    hostOf: (computerId) => (computerId === WIRE_COMPUTER_ID ? host : null),
    channelOf: (hostId) => (hostId === host ? WIRE_COMPUTER_ID : null),
    channel: () => channel() as AgentSyncChannel | null,
    reported: (computerId) => home.reports.latest(computerId)?.runs ?? null,
    facts: async (agentId) => {
      const one = facts(agentId);
      if (!one) return null;
      return {
        // What must never cross sits beside what does.
        manifest: {
          id: agentId,
          name: one.name,
          runtime: 'claude-code',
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
  };
}

/** The folder every computer process's data folder is made in; the suite removes it. */
export const COPIES_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-wire-copies-'));

/** A computer process's copies, over a fresh data folder, counting each copy it writes. */
export function agentsComputer(): WireAgentsComputer {
  const dorkHome = fs.mkdtempSync(path.join(COPIES_ROOT, 'computer-'));
  const writes = new Map<string, number>();
  const server = new AgentSyncServer(
    () => dorkHome,
    async (file, text) => {
      const agentId = path.basename(file, '.json');
      writes.set(agentId, (writes.get(agentId) ?? 0) + 1);
      await writeFileAtomic(file, text, { mode: 0o600 });
    }
  );
  return {
    features: () => server.features(),
    handle: (frame, emit) => server.handle(frame, emit),
    facts: () => server.facts(),
    writes: (agentId) => writes.get(agentId) ?? 0,
  };
}
