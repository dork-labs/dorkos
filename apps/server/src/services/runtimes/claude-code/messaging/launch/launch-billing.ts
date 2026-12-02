/**
 * What a Claude Code launch bills, read from its settings alone (no secret is
 * resolved): the recovery route's proof (`required-launch.ts`) and the check
 * that an automatic account move lands only on an account that bills its own
 * plan (DOR-3248). A leaf, so the account readers can ask it.
 *
 * @module services/runtimes/claude-code/messaging/launch/launch-billing
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CREDITS_BLANKED_SETTINGS_NAMES,
  folderSettingsFiles,
  routesOrPays,
} from '../credits-launch.js';
import { envBillsPerToken } from '../per-token-billing.js';

/**
 * Whether a launch from these settings is proved to bill an account's own
 * plan: no API key, gateway token, key helper, other endpoint or other
 * provider in an account folder's `settings.json` or a working folder's
 * settings. Anything it cannot read or does not know counts as not proved.
 * Nothing picks an account on its own unless this holds (DOR-3248); this
 * process's own environment and stored key are judged once for the computer
 * (`predictLaunchBillsPerToken`).
 *
 * @param place.root - An account folder, whose `settings.json` is read.
 * @param place.cwd - A working folder, whose settings are read.
 */
export function launchBillsOwnPlan(place: { root?: string; cwd?: string }): boolean {
  const files = [
    ...(place.root === undefined ? [] : [join(place.root, 'settings.json')]),
    ...(place.cwd === undefined ? [] : folderSettingsFiles(place.cwd)),
  ];
  try {
    return !envBillsPerToken(routeEnvironment({}, false, files));
  } catch {
    return false;
  }
}

/**
 * The environment a launch's settings files and final settings make, refusing
 * any route it cannot prove: a key helper, unreadable settings, another
 * endpoint or another provider throw.
 *
 * @param environment - The environment the launch starts from.
 * @param credits - Whether the launch runs on DorkOS credits, whose endpoint it sets itself.
 * @param files - Settings files, in the order they apply; a missing one is skipped.
 * @param finalSettings - The launch's own flag-level settings, applied last.
 * @throws {Error} When the route cannot be proved.
 */
export function routeEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  credits: boolean,
  files: readonly string[],
  finalSettings?: unknown
): Record<string, string | undefined> {
  let merged: Record<string, string | undefined> = { ...environment };
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    const settings: unknown = JSON.parse(text);
    merged = billingSettings(merged, settings);
  }
  if (finalSettings !== undefined) merged = billingSettings(merged, finalSettings);
  // A final routing/host-auth switch cannot be treated as subscription proof.
  const endpoint = merged.ANTHROPIC_BASE_URL;
  if (!credits && endpoint && endpoint !== 'https://api.anthropic.com')
    throw new Error('Recovery inference source is unknown.');
  for (const [name, value] of Object.entries(merged)) {
    if (
      !value ||
      name === 'ANTHROPIC_API_KEY' ||
      name === 'ANTHROPIC_AUTH_TOKEN' ||
      name === 'ANTHROPIC_BASE_URL'
    )
      continue;
    if (
      CREDITS_BLANKED_SETTINGS_NAMES.some((known) => known === name) ||
      /^CLAUDE_CODE_(?:USE_|SKIP_|HOST_|PROVIDER_|SESSION_ACCESS|GATEWAY)/.test(name) ||
      (routesOrPays(name) && /(?:BASE_URL|AUTH|KEY|TOKEN|HEADERS)/.test(name))
    ) {
      throw new Error('Recovery inference source is unsupported.');
    }
  }
  return merged;
}

function billingSettings(
  base: Record<string, string | undefined>,
  value: unknown
): Record<string, string | undefined> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Recovery credential settings are unknown.');
  const settings = value as Record<string, unknown>;
  if (settings.apiKeyHelper !== undefined && settings.apiKeyHelper !== '')
    throw new Error('Recovery credential helper is unknown.');
  if (settings.env === undefined) return base;
  if (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env))
    throw new Error('Recovery credential environment is unknown.');
  const result = { ...base };
  for (const [name, value] of Object.entries(settings.env)) {
    if (typeof value !== 'string') throw new Error('Recovery credential environment is unknown.');
    result[name] = value;
  }
  return result;
}
