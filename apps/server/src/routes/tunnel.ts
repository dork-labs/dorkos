/**
 * The person's own tunnel: what turning it on (`PUT /api/tunnel`), turning it off
 * (`DELETE /api/tunnel`) and reading where it stands (`GET /api/tunnel/status`) do. The capability
 * mount serves all three (`tunnel.open_tunnel`, `tunnel.close_tunnel` and `tunnel.get_status`,
 * `services/core/remote/doors/`), running {@link openOwnTunnel}, {@link closeOwnTunnel} and the
 * reader this module installs there when it loads. It serves no route of its own; `http/hono-api.ts`
 * loads it. Live changes come on
 * `GET /api/events` as `tunnel_status`.
 *
 * @module routes/tunnel
 */
import { createHash } from 'node:crypto';
import { env } from '../env.js';
import { getLocalCockpitPort } from '../lib/trusted-origins.js';
import { tunnelManager } from '../services/core/tunnel-manager.js';
import { TunnelPortMismatchError } from '../services/core/remote/own-tunnel-ingress.js';
import { configManager } from '../services/core/config-manager.js';
import { logConfigWrite } from '../services/core/operator/config-write.js';
import { canExpose } from '../services/core/auth/exposure-guard.js';
import { resolveTunnelSettings } from '../services/core/config/tunnel-settings.js';
import { sealHeldState } from '../services/core/capabilities/declarations/held-state.js';
import type { StepUpStatement } from '../services/core/capabilities/declarations/step-up-hold.js';
import { logger, logError } from '../lib/logger.js';
import { refuseFrontDoor } from '../services/core/remote/doors/front-door-refusals.js';
import { setOwnTunnelCloser } from '../services/core/remote/doors/tunnel-close-capability.js';
import { setOwnTunnelOpener } from '../services/core/remote/doors/tunnel-open-capability.js';
import { setOwnTunnelStatusReader } from '../services/core/remote/doors/tunnel-status-capability.js';
import { setRemoteAccessHost } from '../services/core/remote/doors/remote-access-action-capabilities.js';

/**
 * Refuse a start a tunnel already open or a missing login rules out, on the ask and again on the
 * confirm.
 */
function refuseUnlessOpenable(order: 'running-first' | 'login-first'): void {
  // Asked of the manager rather than of `status.connected`, which goes false for as long as ngrok
  // is reconnecting while the listener is still open: reading it turned a momentary disconnect
  // into `start()` throwing 'Tunnel is already running', answered as a 500 (DOR-1738). Not a
  // failure: the answer converges on a tunnel that is up, with its address.
  const running = () => {
    if (!tunnelManager.isRunning) return;
    refuseFrontDoor('TUNNEL_RUNNING', { url: tunnelManager.status.url ?? null });
  };
  if (order === 'running-first') running();
  // Exposure guard (task 1.3): never open a public tunnel without a real login. Allowed only when
  // an owner account exists: every request through the tunnel is another device, which always
  // signs in as it (ADR 261015-125850). The `auth_required_for_exposure` code routes the client
  // into owner-account creation.
  if (!canExpose()) {
    if (order === 'running-first') {
      logger.warn('[Tunnel] Blocked start — exposing DorkOS requires an owner account');
    }
    refuseFrontDoor('REMOTE_ACCESS_NEEDS_LOGIN');
  }
  if (order === 'login-first') running();
}

/** The saved tunnel settings as one string, to tell whether they changed under the sheet. */
const savedSettings = (): string => JSON.stringify(configManager.get('tunnel')) ?? '';

/**
 * What to open the tunnel with: the same resolver the boot-time autostart reads, so the two
 * cannot disagree about what "the tunnel's settings" are (DOR-1738).
 */
const tunnelConfigNow = () =>
  resolveTunnelSettings({
    env,
    stored: configManager.get('tunnel'),
    fallbackPort: getLocalCockpitPort(),
  }).config;

/**
 * What "Confirm it's you" holds for turning the person's own tunnel on, or the refusal when it
 * can't be turned on as things stand. The credentials are bound by their hash, never shown.
 */
function ownTunnelStatement(): StepUpStatement {
  refuseUnlessOpenable('running-first');
  const config = tunnelConfigNow();
  if (!config.authtoken) refuseFrontDoor('TUNNEL_TOKEN_MISSING');
  return {
    target: 'own-tunnel',
    input: {
      port: config.port,
      domain: config.domain ?? null,
      credentialsHash: createHash('sha256')
        .update(JSON.stringify([config.authtoken, config.basicAuth ?? null]))
        .digest('hex'),
    },
    reason: 'Turn on Remote Access through your tunnel.',
    heldState: savedSettings(),
  };
}

/**
 * Turn on the person's own tunnel and save `tunnel.enabled: true`: what `PUT /api/tunnel` runs
 * once confirmed (`tunnel.open_tunnel`).
 *
 * @param heldState - The settings the person confirmed, sealed.
 */
async function openOwnTunnel(heldState: string | undefined): Promise<{ url: string | null }> {
  if (sealHeldState(savedSettings()) !== heldState) refuseFrontDoor('TUNNEL_SETTINGS_CHANGED');
  refuseUnlessOpenable('login-first');
  try {
    await tunnelManager.start(tunnelConfigNow());

    // Persist enabled state
    const before = configManager.get('tunnel');
    configManager.set('tunnel', { ...before, enabled: true });
    logConfigWrite('the tunnel route', 'tunnel', before, configManager.get('tunnel'));

    return { url: tunnelManager.status.url };
  } catch (err) {
    // A TUNNEL_PORT the tunnel can't use is a setting to fix, not a fault: 409 with a stable code
    // the app and scripts can act on (DOR-4263).
    if (err instanceof TunnelPortMismatchError) {
      logger.warn('[Tunnel] Refused start — TUNNEL_PORT points past Remote Access');
      refuseFrontDoor('TUNNEL_PORT_UNREACHABLE');
    }
    // Say what went wrong in the log, where a person debugging reads it: the answer carries one
    // fixed sentence, never the error's own text (GitHub #1458).
    logger.error('[Tunnel] Failed to start', logError(err));
    refuseFrontDoor('TUNNEL_START_FAILED');
  }
}

setOwnTunnelOpener({ statement: ownTunnelStatement, open: openOwnTunnel });

/**
 * Turn off the person's own tunnel and save `tunnel.enabled: false`: what `DELETE /api/tunnel`
 * runs, now `tunnel.close_tunnel` on the capability mount with no bar, since stopping only ever
 * narrows exposure (DOR-574, DOR-4978). It stops the OWN tunnel only; DorkOS managed remote access
 * has its own close (DOR-2086). Rejects when either step fails; the capability answers that.
 *
 * @internal Exported for testing.
 */
export async function closeOwnTunnel(): Promise<void> {
  await tunnelManager.stopOwnTunnel();
  const tunnelConfig = configManager.get('tunnel');
  configManager.set('tunnel', { ...tunnelConfig, enabled: false });
  logConfigWrite('the tunnel route', 'tunnel', tunnelConfig, configManager.get('tunnel'));
}

setOwnTunnelCloser({ closeOwnTunnel });

// `GET /api/tunnel/status` is `tunnel.get_status` on the capability mount (DOR-4978).
setOwnTunnelStatusReader(() => tunnelManager.status);

/**
 * Stop the person's own tunnel and save `tunnel.enabled: false`, for choosing remote access `off`
 * (`remote-access.select_mode`): only a running own tunnel is stopped, and the setting is written
 * only when it was on.
 */
async function stopOwnTunnelForModeOff(): Promise<void> {
  if (tunnelManager.getMode() === 'byo') await tunnelManager.stopOwnTunnel();
  const tunnelConfig = configManager.get('tunnel');
  if (!tunnelConfig?.enabled) return;
  configManager.set('tunnel', { ...tunnelConfig, enabled: false });
  logConfigWrite('turning remote access off', 'tunnel', tunnelConfig, configManager.get('tunnel'));
}

// Starting managed setup and choosing a mode read the login check and stop the own tunnel through
// this host, so their capability folder imports neither (DOR-4978).
setRemoteAccessHost({ canExpose, stopOwnTunnel: stopOwnTunnelForModeOff });
