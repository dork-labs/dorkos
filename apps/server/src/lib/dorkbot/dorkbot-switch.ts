/**
 * The DorkBot switch (spec `send-to-an-agent` §13): whether this server makes
 * DorkBot, and what a feature that needs it says when it is off.
 *
 * `agents.dorkBot` in config, with `DORKOS_DORKBOT` winning when set. It lives
 * in `lib/` because boot, `#team`, onboarding and tasks all read it, and none of
 * them should import another domain for one config read.
 *
 * @module lib/dorkbot/dorkbot-switch
 */
import { DORKBOT_OFF_MESSAGE } from '@dorkos/shared/dorkbot-templates';
import { env } from '../../env.js';
import { configManager } from '../../services/core/config-manager.js';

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
