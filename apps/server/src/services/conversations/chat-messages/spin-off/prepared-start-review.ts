/** Release-time policy inspection for a pending chatless spin-off. */
import {
  clampModeToCeiling,
  levelOfMode,
  stricterLevel,
  resolveCeilingLevel,
} from '@dorkos/shared/permission-semantics';
import type { PreparedHandover } from '../../../runs/prepared/hand-over.js';
import type { PreparedStartOwnerOptions } from './prepared-start-owner.js';
import { checkedStart } from './session-start-preflight.js';
import type { StartServices } from './start-services.js';
import type { SessionStartArgs } from './input.js';

/** The prompt and seed live only in the pending handover; no approval token is retained. */
export interface StartReview {
  options: Omit<SessionStartArgs, 'prompt' | 'seedContext'>;
  byPerson: boolean;
  mode: string;
}

/** Only permission facts may change at release. */
export type StartRecheck = {
  mode: string;
  /** Synchronous last check for a restriction that can change during admission. */
  stillCurrent?: () => boolean;
} & Pick<PreparedHandover['start'], 'permissionCeiling' | 'carriedMarks'>;

/** Re-run only the shared launch checks. No claims, approvals, writes or input. */
export function checkPrepared(
  services: StartServices,
  deps: Parameters<typeof checkedStart>[1]
): PreparedStartOwnerOptions['revalidate'] {
  return async (owner, start, review) => {
    const args = { ...review.options, prompt: start.content, seedContext: start.seedContext };
    const checked = await checkedStart(
      services,
      deps,
      args,
      () => ({ agentPath: owner.path, raisedCard: review.byPerson }),
      services.checkAccountLaunch,
      start.sessionId
    );
    if (
      'content' in checked ||
      checked.caller.id !== owner.id ||
      checked.cwd !== start.cwd ||
      checked.runtimeType !== start.runtime ||
      checked.account?.id !== start.accountHint
    )
      return null;
    const modes = checked.runtime.getCapabilities().permissionModes;
    const before = levelOfMode(modes, review.mode);
    const now = levelOfMode(modes, checked.permission.mode);
    if (!before || !now) return null;
    // Keep actual turn marks separate from the selected mode. In particular an
    // unmarked, chatless start must not acquire a synthetic turn ceiling.
    const prior = start.permissionCeiling;
    const current = checked.markedCeiling.permissionCeiling;
    const ceiling = prior && current ? [prior, current].flat() : (prior ?? current);
    const selected = stricterLevel(before, now);
    const bound = ceiling ? stricterLevel(selected, resolveCeilingLevel(modes, ceiling)) : selected;
    return {
      mode: clampModeToCeiling(modes, review.mode, bound),
      permissionCeiling: ceiling,
      carriedMarks: start.carriedMarks ?? checked.markedCeiling.carriedMarks,
    };
  };
}
