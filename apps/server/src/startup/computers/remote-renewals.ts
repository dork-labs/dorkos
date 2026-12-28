/**
 * The rules copies a status answer renews on another computer (spec
 * `space-computer-contract` §5.6; step W17): each copy of a run still live
 * there, or in its background phase after its turn. A background copy whose
 * chat ended, or whose agent is paused, is not renewed again: the computer is
 * told to drop it with the same status. DorkOS refuses that work's own calls
 * at each call already (`background-call-reads.ts`); this ends what the
 * computer decides by its copy. A stop asked after the turn ended ends it at
 * once ({@link stopBackground}).
 *
 * @module startup/computers/remote-renewals
 */
import type { SignedRulesCopy } from '@dorkos/shared/wire/rules';
import { logger } from '../../lib/logger.js';
import type {
  BackgroundEnd,
  HomeRules,
  RulesChannel,
} from '../../services/core/hub-relay/rules-copy/home-rules.js';
import { backgroundCalls } from '../agent-tool-reach/background-call-reads.js';

/** What the renewals read. */
export interface RemoteRenewalDeps {
  readonly home: Pick<HomeRules, 'renewalsFor' | 'views' | 'endBackground'>;
  /** Drop what is kept for each run that is neither live nor in its background phase. */
  prune(): void;
}

/**
 * Whether a run's chat has ended, by the home's own records. One that cannot be
 * read has not: the next status reads it again, and every call is refused meanwhile.
 *
 * @param sessionId - The chat.
 * @param runId - The run.
 */
export function chatOver(sessionId: string, runId: string): boolean {
  try {
    return backgroundCalls()?.chatEnded(sessionId, runId) ?? false;
  } catch (error) {
    logger.warn('[SpaceComputers] could not read whether a run’s chat ended', {
      runId,
      error: (error as Error).name,
    });
    return false;
  }
}

/**
 * The renewals for one computer's status answer.
 *
 * @param deps - The home's copies and the kept rules.
 */
export function remoteRenewals(deps: RemoteRenewalDeps) {
  return (computerId: string): SignedRulesCopy[] => {
    for (const { run } of deps.home.views.onComputer(computerId)) {
      if (run.phase !== 'background') continue;
      const why: BackgroundEnd | null = backgroundCalls()?.agentPaused(run.agentId)
        ? 'paused'
        : chatOver(run.sessionId, run.runId)
          ? 'chat_ended'
          : null;
      if (why) deps.home.endBackground(run.runId, why);
    }
    deps.prune();
    return deps.home.renewalsFor(computerId);
  };
}

/**
 * End a run's background copy because a stop or pause was asked after its turn
 * (§5.6 item 5): it is not renewed again, and the computer is told now, or with
 * its next status when it is away.
 *
 * @param home - The home's copies.
 * @param channelOf - A computer's live connection, or `null` while it is away.
 */
export function stopBackground(
  home: Pick<HomeRules, 'views' | 'endBackground' | 'dropExpired'>,
  channelOf: (computerId: string) => RulesChannel | null
) {
  return (runId: string, why: BackgroundEnd): void => {
    const view = home.views.live(runId);
    if (!view) return;
    home.endBackground(runId, why);
    const channel = channelOf(view.run.computerId);
    if (!channel) return;
    void home.dropExpired(channel).catch((error: unknown) => {
      logger.warn('[SpaceComputers] could not drop a stopped run’s rules', {
        error: (error as Error).name,
      });
    });
  };
}
