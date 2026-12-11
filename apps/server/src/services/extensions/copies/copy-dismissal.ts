/**
 * The "Not now" a person gives one copy of an extension, as the `extensions`
 * config it leaves. Pure; the manager writes it. Moved out of
 * `extension-manager.ts` (Hard Rule 9).
 *
 * @module services/extensions/copies/copy-dismissal
 */
import path from 'node:path';
import type { ExtensionRecord } from '@dorkos/extension-api';
import type { UserConfig } from '@dorkos/shared/config-schema';

type ExtensionsConfig = UserConfig['extensions'];

/**
 * The config with this exact copy put off, so the Activity inbox does not ask
 * about it again until its path, plugin or version changes. Shared by "Not
 * now" and by "Stop it", which is the same answer given later.
 *
 * @param before - `config.extensions` now.
 * @param record - The copy.
 * @param now - When the person answered.
 */
export function withDismissal(
  before: ExtensionsConfig,
  record: ExtensionRecord,
  now: Date = new Date()
): ExtensionsConfig {
  return {
    ...before,
    dismissedApprovals: {
      ...(before.dismissedApprovals ?? {}),
      [record.id]: {
        path: path.resolve(record.path),
        ...(record.sourcePlugin ? { plugin: record.sourcePlugin } : {}),
        version: record.manifest.version,
        dismissedAt: now.toISOString(),
      },
    },
  };
}
