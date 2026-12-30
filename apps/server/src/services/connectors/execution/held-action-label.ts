/**
 * What the approval card calls an action waiting in a connected app.
 *
 * @module services/connectors/execution/held-action-label
 */
import {
  APPROVAL_SUBJECT_LABEL_MAX_LENGTH,
  revealHiddenApprovalText,
} from '@dorkos/shared/approval-schemas';
import { redactConnectedAppArgument } from '../../../lib/approvals/connected-app-secrets.js';
import type { HoldRecord } from './hold-activity.js';

/** The label's own words, around the three names. */
const label = (action: string, app: string, agent: string) =>
  `“${action}” in ${app}, asked by ${agent}`;

/** Cut a name to a length with "…", never through the middle of a character. */
function cut(name: string, max: number): string {
  if (name.length <= max) return name;
  let kept = '';
  for (const char of name) {
    if (kept.length + char.length > max - 1) break;
    kept += char;
  }
  return `${kept}…`;
}

/**
 * Name a waiting action by what it does, its app and the agent that asked, e.g.
 * `“Delete message” in Gmail, asked by Scout`.
 *
 * All three always show. When they do not fit the card's label together, the longest gives way
 * first, so one long name never pushes another off the end. The agent comes last: it can choose
 * its own name, and nothing it puts there can stand in front of the action or the app.
 *
 * @param held - Who asked, and for what.
 * @returns The label, within `APPROVAL_SUBJECT_LABEL_MAX_LENGTH`.
 */
export function heldActionLabel(held: Pick<HoldRecord, 'requester' | 'action'>): string {
  // Swept for secrets before any cut: a cut one no longer looks like a secret.
  const names = [held.action.actionName, held.action.serviceName, held.requester.name].map((name) =>
    redactConnectedAppArgument(revealHiddenApprovalText(name))
  ) as [string, string, string];
  const room = APPROVAL_SUBJECT_LABEL_MAX_LENGTH - label('', '', '').length;
  // The longest length every name can have at once: the most any one of them keeps.
  let most = Math.max(...names.map((name) => name.length));
  while (names.reduce((sum, name) => sum + Math.min(name.length, most), 0) > room) most -= 1;
  const [action, app, agent] = names.map((name) => cut(name, most)) as typeof names;
  return label(action, app, agent);
}
