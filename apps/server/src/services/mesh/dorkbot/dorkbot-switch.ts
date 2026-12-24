/**
 * Boot's DorkBot step under the switch (spec `send-to-an-agent` §13; the switch
 * itself is `lib/dorkbot/dorkbot-switch`). Off means boot never creates DorkBot; it never removes one that exists, because a
 * system agent cannot be unregistered.
 *
 * @module services/mesh/dorkbot/dorkbot-switch
 */
import type { MeshCore } from '@dorkos/mesh';
import { isDorkBotOn } from '../../../lib/dorkbot/dorkbot-switch.js';
import { ensureDorkBot } from '../ensure-dorkbot.js';

/**
 * Boot's DorkBot step: make sure DorkBot exists, unless the switch is off. Off,
 * nothing is made and a DorkBot already there is left as it is, and nothing
 * else at boot waits for it.
 *
 * @param meshCore - The agent registry.
 * @param dorkHome - DorkOS's data directory.
 * @param onMinted - Told the id and folder of a DorkBot minted now (see `ensureDorkBot`).
 * @param on - Whether DorkBot is on; read from config and the env by default.
 * @returns `'off'` when the step was skipped, `'ensured'` otherwise.
 */
export async function ensureDorkBotUnlessOff(
  meshCore: MeshCore,
  dorkHome: string,
  onMinted?: (agentId: string, folder: string) => void,
  on: boolean = isDorkBotOn()
): Promise<'off' | 'ensured'> {
  if (!on) return 'off';
  await ensureDorkBot(meshCore, dorkHome, onMinted);
  return 'ensured';
}
