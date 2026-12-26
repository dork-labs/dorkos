/**
 * The words the permissions pages use for a state and for where it came from.
 * One place, so the Settings page, an agent's page and the dialog cannot
 * describe the same state three ways.
 *
 * @module features/permissions/lib/permission-copy
 */
import type {
  FilesAndCommandsSource,
  PermissionPreset,
  PermissionSource,
  PermissionState,
} from '@dorkos/shared/permissions';

/** A state as a person reads it. */
export const STATE_LABEL: Record<PermissionState, string> = {
  blocked: 'Blocked',
  ask: 'Ask',
  allowed: 'Allowed',
};

/** A preset as a person reads it. */
export const PRESET_LABEL: Record<PermissionPreset, string> = {
  careful: 'Careful',
  balanced: 'Balanced',
  full: 'Full power',
  trusted: 'Trusted',
};

/** What each preset means, in one line. */
export const PRESET_SUMMARY: Record<PermissionPreset, string> = {
  careful: 'Agents ask before they change anything, and can’t reach outside DorkOS.',
  balanced: 'Agents run their rooms and ask before anything wider.',
  full: 'Agents do everyday work alone and ask before installs or settings changes.',
  trusted: 'Agents work on their own, and everything they do is recorded.',
};

/**
 * The short line under a default-layer row saying where its state came from.
 * Empty for a floor, which the row says in words of its own.
 *
 * @param source - The resolved source.
 * @param preset - The chosen preset, or `null` for not chosen yet (read as Trusted).
 */
export function defaultSourceText(
  source: PermissionSource,
  preset: PermissionPreset | null
): string {
  switch (source) {
    case 'default-area':
    case 'default-action':
      return 'Changed from your preset';
    case 'preset':
      return `From ${PRESET_LABEL[preset ?? 'trusted']}`;
    default:
      return '';
  }
}

/** The row about editing files and running commands, which takes a stop, not a state. */
export const FILES_LABEL = 'Files & commands';

/** What that row covers. */
export const FILES_DESCRIPTION = 'Editing files and running commands';

/** Said on a row that offers Block and Ask only. */
export const BLOCK_OR_ASK = 'This can be Block or Ask.';

/** Said where a row shows Ask and holds a read, or is one: Ask never stops a read. */
export const READS_DONT_ASK = 'Reads don’t ask.';

/** What Blocked means, said once wherever it is explained. */
export const BLOCKED_IS_NOT_A_SANDBOX =
  'Blocked stops agents that follow the rules. It isn’t a sandbox.';

/**
 * What no rule does, said wherever rules are shown (DOR-3292): an agent can
 * read any file in its own folder, whatever its rules say. Two blocks, each
 * under the 15-word cap, together the ticket's line word for word.
 */
export const RULES_DONT_HIDE_FOLDER_FILES = [
  'Rules limit tools, not what an agent can see in its own folder.',
  'Keep secrets outside it.',
] as const;

/**
 * Where a Files & commands stop came from, in words.
 *
 * @param source - The resolved source.
 */
export function filesSourceText(source: FilesAndCommandsSource): string {
  switch (source) {
    case 'agent':
      return 'Set for this agent';
    case 'runtime':
      return 'Set in Settings → Runtimes';
    case 'default':
      return 'The setting everyone has';
    case 'runtime-own':
      return 'Not set, so each AI tool uses its own default';
  }
}
