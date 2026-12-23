import { statfs } from 'node:fs/promises';
import os from 'node:os';
import type { ProcessCapacity } from '@dorkos/shared/running-chats';
import { agentLaunchMaxLive } from '../../session/launch/launch-session.js';

/** How much room this computer has right now, as `GET /api/config` reports it. */
export interface ServerCapacity {
  /** The cap on chats agents may run at once (`runtimes.maxAgentChats`). */
  maxAgentChats: number;
  /** One-minute load average, or `null` where the system reports none (Windows). */
  loadAverage: number | null;
  /** Free bytes on the disk holding `dir`, or `null` when it cannot be read. */
  freeDiskBytes: number | null;
  /**
   * Claude programs running against the warm ceiling
   * (`runtimes.claudeCode.maxWarmProcesses`), and whether a person set that
   * number or it is sized to memory. `null` when no runtime keeps warm processes.
   */
  warmProcesses: Pick<ProcessCapacity, 'used' | 'size' | 'sizedBy'> | null;
}

/** The runtime registry's reads this needs; the route passes the real one. */
interface RuntimeReader {
  getAllCapabilities(): Record<string, unknown>;
  get(type: string): { getProcessCapacity?(): ProcessCapacity };
}

/** The first registered runtime's process limit, or null when none has one. */
function warmProcesses(runtimeRegistry: RuntimeReader): ServerCapacity['warmProcesses'] {
  for (const type of Object.keys(runtimeRegistry.getAllCapabilities())) {
    const capacity = runtimeRegistry.get(type).getProcessCapacity?.();
    if (capacity) return { used: capacity.used, size: capacity.size, sizedBy: capacity.sizedBy };
  }
  return null;
}

/**
 * Read the figures the Team view's top line shows.
 *
 * A figure that cannot be read comes back `null` rather than failing the whole
 * config read, which every screen in the app depends on.
 *
 * @param dir - A directory on the disk to measure: the DorkOS data directory.
 * @param runtimes - The runtime registry, for the warm-process figure.
 */
export async function describeCapacity(
  dir: string,
  runtimes?: RuntimeReader
): Promise<ServerCapacity> {
  const [load] = os.loadavg();
  let freeDiskBytes: number | null = null;
  try {
    const stats = await statfs(dir);
    freeDiskBytes = stats.bavail * stats.bsize;
  } catch {
    // Unreadable disk figure: the top line leaves it out.
  }
  return {
    maxAgentChats: agentLaunchMaxLive(),
    // Windows answers 0 always, which is "no reading", not "no load".
    loadAverage: process.platform === 'win32' ? null : load,
    freeDiskBytes,
    warmProcesses: runtimes ? warmProcesses(runtimes) : null,
  };
}
