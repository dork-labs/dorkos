/**
 * The Activity lines DorkOS writes about a runtime's own config, built on the
 * space side (spec `computer-side-starts-alone` §5.5, C23b): a folder's Codex
 * settings that loaded, OpenCode restarting for a folder's plugins, and the
 * folders Codex trusts in the person's settings.
 *
 * The computer-side code that sees each one reports through its own port and
 * never names the Activity service; these writers fill those ports at boot
 * and are the only place the line's actor is chosen: DorkOS, always.
 *
 * @module services/record/activity/runtime-config-activity
 */
import path from 'node:path';
import type { ActivityService } from './activity-service.js';

// Each shape is written out here, the fields the line reads, so this space-side file names no
// turn code; the computer's own entry types fit them.

/** A folder's Codex settings that loaded. */
interface ProjectConfigLine {
  cwd: string;
  summary: string;
  files: string[];
}

/** OpenCode restarted because a folder gained plugins. */
interface PluginRestartLine {
  folder: string;
  summary: string;
  folders: string[];
}

/** The folders Codex trusts, and the settings files that name them. */
interface TrustedFoldersLine {
  folders: string[];
  files: string[];
}

/** The project file Codex reads in a trusted folder. */
const CODEX_PROJECT_CONFIG = path.join('.codex', 'config.toml');

/** DorkOS as the actor of a line it writes on its own. */
const BY_DORKOS = { actorType: 'system', actorLabel: 'DorkOS', category: 'system' } as const;

/**
 * Build the writer that records a loaded folder config in the Activity feed.
 *
 * @param activityService - The Activity feed writer.
 */
export function createProjectConfigActivityWriter(
  activityService: Pick<ActivityService, 'emit'>
): (entry: ProjectConfigLine) => void {
  return (entry) => {
    void activityService.emit({
      ...BY_DORKOS,
      eventType: 'codex_project_config.loaded',
      resourceType: 'folder',
      resourceId: entry.cwd,
      summary: entry.summary,
      metadata: { file: CODEX_PROJECT_CONFIG, files: entry.files },
    });
  };
}

/**
 * Build the writer that records a plugin restart in the Activity feed.
 *
 * @param activityService - The Activity feed writer.
 */
export function createPluginRestartActivityWriter(
  activityService: Pick<ActivityService, 'emit'>
): (entry: PluginRestartLine) => void {
  return (entry) => {
    void activityService.emit({
      ...BY_DORKOS,
      eventType: 'opencode_project_plugins.restarted',
      resourceType: 'folder',
      resourceId: entry.folder,
      summary: entry.summary,
      metadata: { folders: entry.folders },
    });
  };
}

/**
 * Build the writer that names the folders Codex trusts in the person's settings.
 *
 * @param activityService - The Activity feed writer.
 */
export function createTrustedFoldersActivityWriter(
  activityService: Pick<ActivityService, 'emit'>
): (found: TrustedFoldersLine) => Promise<void> {
  return async ({ folders, files }) => {
    await activityService.emit({
      ...BY_DORKOS,
      eventType: 'codex_trusted_folders.noticed',
      resourceType: 'folder',
      resourceId: folders[0]!,
      summary:
        folders.length === 1
          ? 'Codex trusts 1 folder in your settings. Review it in Codex.'
          : `Codex trusts ${folders.length} folders in your settings. Review them in Codex.`,
      metadata: {
        folders,
        files,
        why: 'Before Oct 5, Codex could add a folder here when a DorkOS chat could edit files.',
      },
    });
  };
}
