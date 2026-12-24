/**
 * The DorkBot switch (spec `send-to-an-agent` §13): whether this server makes
 * DorkBot, and the sentences a feature that needs it says when it is off.
 *
 * `agents.dorkBot` in config, with `DORKOS_DORKBOT` winning when set. Off means
 * boot never creates DorkBot; it never removes one that exists, because a
 * system agent cannot be unregistered.
 *
 * @module services/mesh/dorkbot/dorkbot-switch
 */
import type { MeshCore } from '@dorkos/mesh';
import { DORKBOT_OFF_MESSAGE } from '@dorkos/shared/dorkbot-templates';
import { env } from '../../../env.js';
import { configManager } from '../../core/config-manager.js';
import { ensureDorkBot } from '../ensure-dorkbot.js';

/** What a background task with no agent of its own answers while the switch is off. */
export const NO_AGENT_DORKBOT_OFF_MESSAGE = `No agent to run this. ${DORKBOT_OFF_MESSAGE}`;

/**
 * Whether this server makes DorkBot. Before config is loaded (a unit test that
 * never starts it) it reads as on, today's behaviour.
 *
 * @param stored - The stored `agents.dorkBot`; read from config when omitted.
 * @param override - `DORKOS_DORKBOT`, which wins when set.
 */
export function isDorkBotOn(
  stored: 'on' | 'off' | undefined = configManager?.get('agents')?.dorkBot,
  override: 'on' | 'off' | undefined = env.DORKOS_DORKBOT
): boolean {
  return (override ?? stored ?? 'on') === 'on';
}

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
