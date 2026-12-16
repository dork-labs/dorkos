import type { TaskConnectorRead } from '@dorkos/shared/types';

/** An app's name from its toolkit id: `linear` reads Linear. */
function appName(toolkit: string): string {
  return toolkit
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * A read's name from DorkOS's catalog: the app, then the operation in words.
 * `linear` and `LINEAR_LIST_LINEAR_ISSUES` read "Linear: List linear issues".
 *
 * @param read - One resolved read.
 */
export function connectorReadName(read: Pick<TaskConnectorRead, 'toolkit' | 'operationSlug'>) {
  const prefix = `${read.toolkit.toUpperCase().replace(/-/g, '_')}_`;
  const slug = read.operationSlug.startsWith(prefix)
    ? read.operationSlug.slice(prefix.length)
    : read.operationSlug;
  const words = slug.toLowerCase().replace(/_/g, ' ');
  return `${appName(read.toolkit)}: ${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * One line on where a read stands, at most 15 words.
 *
 * @param read - One resolved read.
 */
export function connectorReadNote(read: TaskConnectorRead): string {
  const app = appName(read.toolkit);
  switch (read.status) {
    case 'approved':
      return 'Approved. Runs read this on their own.';
    case 'ready':
      return 'Needs your yes.';
    case 'stale':
      return 'The approved version is gone. Approve the current one.';
    case 'refused':
      switch (read.reason) {
        case 'no_agent':
          return 'This schedule has no agent to read with.';
        case 'no_connection':
          return `Give this agent a ${app} account first.`;
        case 'several_connections':
          return `This agent has more than one ${app} account. Keep one.`;
        case 'not_a_read':
          return 'This changes things, so it never runs on its own.';
        case 'unavailable':
          return 'Connected apps can’t be checked right now.';
        default:
          return 'This agent wasn’t given this action.';
      }
  }
}
