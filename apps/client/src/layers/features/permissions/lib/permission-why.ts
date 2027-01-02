/**
 * The "why?" line behind every permission state (spec `agent-permissions`,
 * task 4.2): where the state comes from, then who last changed it, when, and
 * where. One place, so every surface that shows a state explains it the same
 * way.
 *
 * The honesty rule of the history holds here too: with login off DorkOS cannot
 * tell the person at the keyboard from any other program running as them, so a
 * change is "someone on this computer", never "you", and the line says why.
 *
 * @module features/permissions/lib/permission-why
 */
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import type {
  FilesAndCommandsSource,
  PermissionLastChange,
  PermissionPreset,
  PermissionSource,
  PermissionState,
  PermissionSurface,
} from '@dorkos/shared/permissions';
import { stopLabel } from '@/layers/shared/ui';
import { BLOCK_OR_ASK, PRESET_LABEL, STATE_LABEL } from './permission-copy';

/** What a state is explained from. */
export interface StateWhyInput {
  /** The state shown. */
  state: PermissionState;
  /** The layer that decided it. */
  source: PermissionSource;
  /** Set when the third-party-code rule turned an area's Allowed into Ask. */
  destructiveAsk?: true;
  /** The chosen preset, or `null` while none is chosen. */
  preset: PermissionPreset | null;
  /** The agent the state belongs to, named in lists that span agents. */
  agentName?: string;
  /** The state is one action's, not a whole area's. */
  forAction?: boolean;
  /** The action asks whatever is saved. */
  neverAllowed?: boolean;
  /** The action is a tool a running extension added (DOR-2685). */
  fromExtension?: boolean;
}

/** "the default (Careful)"; an install that never chose reads as Trusted. */
function theDefault(preset: PermissionPreset | null): string {
  return `the default (${PRESET_LABEL[preset ?? 'trusted']})`;
}

/**
 * Where a state comes from, in one sentence, e.g. "Allowed, from the default
 * (Full power)." or "Ask. This can be Block or Ask."
 *
 * @param input - The state and where it came from.
 */
export function stateWhy(input: StateWhyInput): string {
  const state = STATE_LABEL[input.state];
  const agent = input.agentName ?? 'this agent';
  switch (input.source) {
    case 'inactive':
      return 'Blocked, because this agent’s access was turned off.';
    case 'floor':
      return input.forAction
        ? `${state}. Actions in this area ask unless set one by one.`
        : `${state}. ${BLOCK_OR_ASK}`;
    case 'always-asks':
      if (input.fromExtension) {
        return `${state}. Extension tools that can delete things always ask.`;
      }
      return input.neverAllowed
        ? `${state}. It always shows you the change first.`
        : `${state}. It shows you the change first unless you set it to Allow.`;
    default:
      break;
  }
  if (input.destructiveAsk) {
    return 'Ask. Actions that run someone else’s code ask unless set one by one.';
  }
  switch (input.source) {
    case 'agent-area':
      return `${state}, set for ${agent}.`;
    case 'agent-action':
      return `${state}, set for this one action on ${agent}.`;
    case 'default-area':
      return `${state} for everyone, changed from ${theDefault(input.preset)}.`;
    case 'default-action':
      return `${state} for everyone, set for this one action.`;
    case 'preset':
      return `${state}, from ${theDefault(input.preset)}.`;
  }
}

/**
 * Where a Files & commands stop comes from, in one sentence.
 *
 * @param stop - The stop shown, or `null` for the runtime's own behaviour.
 * @param source - Where it came from.
 * @param agentName - The agent, named in lists that span agents.
 */
export function filesWhy(
  stop: PermissionStop | null,
  source: FilesAndCommandsSource,
  agentName?: string
): string {
  const label = stop ? stopLabel(stop) : null;
  switch (source) {
    case 'agent':
      return `${label}, set for ${agentName ?? 'this agent'}.`;
    case 'runtime':
      return `${label}, set in Settings → Runtimes.`;
    case 'default':
      return `${label}, the setting everyone has.`;
    case 'runtime-own':
      return 'Not set, so each AI tool uses its own default.';
  }
}

/** Where a change was made, as the end of a sentence. */
const SURFACE_PHRASE: Record<PermissionSurface, string> = {
  settings: ' in Settings',
  'agent-page': ' on the agent’s page',
  'control-center': ' in the Control Center',
  'request-card': ' from a request card',
  'first-run': ' during setup',
  'agent-request': " from an agent's request",
  api: ' through the API',
  cli: ' from the command line',
  upgrade: '',
  undo: ' with Undo',
  'file-edit': '',
};

/** "Sep 23" in the reader's own locale. */
function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Who last changed the setting behind a state, when, and where, e.g. "Changed
 * by someone on this computer on Sep 23 in Settings. Login is off, so DorkOS
 * can't confirm who." `null` when no change is on record (a preset's own
 * value), so the line is left out rather than guessed.
 *
 * @param change - The last change, from the permissions read.
 */
export function lastChangeWhy(change: PermissionLastChange | undefined): string | null {
  if (!change) return null;
  const on = `on ${shortDate(change.occurredAt)}`;
  const where = SURFACE_PHRASE[change.surface];
  switch (change.attribution) {
    case 'signed-in': {
      // "You (signed in as Dalton)" reads mid-sentence as "you (signed in as Dalton)".
      const who = change.actorLabel.charAt(0).toLowerCase() + change.actorLabel.slice(1);
      return `Changed by ${who} ${on}${where}.`;
    }
    case 'local-trust':
      return `Changed ${on}${where}. No password was asked, so who is unknown.`;
    case 'agent-request-approved':
      return `Changed ${on}: ${change.actorLabel}.`;
    case 'agent':
      return `Changed by ${change.actorLabel} ${on}.`;
    case 'upgrade':
      return `Set by an upgrade ${on}.`;
    case 'outside':
      return `Changed outside DorkOS ${on}, in the agent’s settings file.`;
  }
}
