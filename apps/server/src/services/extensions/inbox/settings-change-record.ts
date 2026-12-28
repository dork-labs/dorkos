/**
 * The Activity row a change to a mini app's project settings leaves: a person's own change from
 * its page (`extensions.set_project_settings`) or their "Yes" to an offer
 * (`routes/extension-decisions.ts`).
 *
 * @module services/extensions/inbox/settings-change-record
 */
import type { ActivityActor } from '../../record/activity/activity-actor.js';
import type { ActivityService } from '../../record/activity/activity-service.js';
import { logger } from '../../../lib/logger.js';

/**
 * Record that a mini app's per-project settings changed. A feed that fails never undoes the
 * change: it is logged.
 *
 * @param activity - The Activity feed, when the server has one.
 * @param actor - Who changed them.
 * @param changed - What was changed.
 */
export async function recordSettingsChange(
  activity: Pick<ActivityService, 'emit'> | undefined,
  actor: ActivityActor,
  changed: { extensionId: string; extensionName: string; projectName: string }
): Promise<void> {
  if (!activity) return;
  try {
    await activity.emit({
      ...actor,
      category: 'config',
      eventType: 'config.extension_project_settings_updated',
      resourceType: 'extension',
      resourceId: changed.extensionId,
      resourceLabel: changed.extensionName,
      summary: `${changed.extensionName} settings for ${changed.projectName} changed`,
    });
  } catch (err) {
    logger.warn('[Extensions] Could not record a project settings change', err);
  }
}
