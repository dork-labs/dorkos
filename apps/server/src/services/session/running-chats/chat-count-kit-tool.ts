/**
 * `get_session_count`'s computer-side read, a computer tools kit tool (spec
 * `computer-side-starts-alone` §5.9, step C15): the computer counts the chats
 * its runtimes hold in one folder, and how many still have background work
 * running. The home resolves `agent_id` or `cwd` to that folder first, and
 * shapes the answer the agent reads.
 *
 * @module services/session/running-chats/chat-count-kit-tool
 */
import { z } from 'zod';
import { ChatCountReadingSchema, KIT_READ_IDS } from '@dorkos/shared/computer-kit';
import { defineKitTool, type KitDeps } from '../../core/capability-kit/capability-kit.js';

declare module '../../core/capability-kit/capability-kit.js' {
  interface KitDeps {
    /** This computer's chat inventory, for the chat count read. */
    chatCountDeps?: {
      /** Each registered runtime's chat count in a folder. */
      listSessions(
        projectDir: string
      ): Promise<{ runtime: string; count: number; complete: boolean }[]>;
    };
  }
}

/** The bag's chat inventory, or a composition error. */
function inventoryOf(deps: KitDeps): NonNullable<KitDeps['chatCountDeps']> {
  if (!deps.chatCountDeps)
    throw new Error('The chat count kit tool was composed without chatCountDeps.');
  return deps.chatCountDeps;
}

/** The read: one folder in, each runtime's count and the background-work count out. */
export const chatCountKitTool = defineKitTool({
  id: KIT_READ_IDS.chatCount,
  title: "Count a folder's chats on this computer",
  description: "Count each runtime's chats in one folder, and those with background work running.",
  tier: 'observe',
  area: null,
  areaNote: 'always on',
  input: z.object({ cwd: z.string().min(1).max(4_096) }),
  output: ChatCountReadingSchema,
  surfaces: { mcp: { toolName: 'get_session_count', servers: ['in-session'] } },
  assertDeps: (deps) => void inventoryOf(deps),
  run: async (deps, input) => {
    const runtimes = await inventoryOf(deps).listSessions(input.cwd);
    // Loaded on first call: the running read reaches the runtime registry.
    const { countBackgroundWorkIn } = await import('./background-work.js');
    return { runtimes, backgroundWork: countBackgroundWorkIn(input.cwd) };
  },
});
