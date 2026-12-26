/**
 * The launch's half of an agent folder's allow list (DOR-3039): decide, merge
 * an approved list and its self-grant deny rules into the launch, or ask a
 * person and say why a Never ask chat is refusing. A list too long for its
 * card is told to the person in the Inbox instead (DOR-4455).
 *
 * @module services/runtimes/claude-code/folder-settings/launch-folder-allows
 */
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import type { DirectoryGrant } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../../lib/logger.js';
import { notify } from '../../../notifications/notification-service.js';
import {
  firstTimeToldAbout,
  folderAllowsWaitingStatus,
  mergeFolderAllows,
  resolveFolderAllows,
  selfGrantDenyRules,
  type FolderAllowsTurn,
} from './apply-folder-allows.js';
import { runtimeAsks } from '../../computer-asks.js';
import { isApprovedConnectorReadRule } from '../tool-gate/approved-connector-reads.js';
import { askForFolderAllows, mayAskAboutFolderAllows } from './folder-allow-approval.js';
import {
  recordProducer,
  runRecordProducer,
  type NoticeWarn,
} from '../../../core/record-producer/record-producer.js';

/** What {@link applyFolderAllowsToLaunch} needs beyond the turn itself. */
export interface FolderAllowsLaunch extends FolderAllowsTurn {
  /** The chat the launch is for: another computer's too-long notice names its run (W14). */
  chatId?: string;
  /** The launch options, mutated when a list applies. */
  sdkOptions: Options;
  /** Person-approved rules that exist only for this task launch. */
  taskApprovedAllow?: readonly string[];
  /** The launch's status queue, when notices should be appended directly. */
  statusEvents?: StreamEvent[];
  /** DorkOS's data folder. */
  dorkHome: string;
  /** The launch's Claude Code account folder. */
  accountRoot: string;
  /** Whether the turn runs at Never ask, which refuses what a waiting list would allow. */
  neverAsk: boolean;
  /** The chat's session object, so the waiting notice is told once per chat. */
  chat: object;
  /** Whether the turn may write its own folder setup (DOR-3483). */
  ownFolderOpen?: boolean;
  /**
   * The turn's folder grants: a `write` one stays writable beside the list (DOR-5640). Required,
   * so a launch that leaves them out fails to build.
   */
  grants: readonly DirectoryGrant[] | undefined;
}

/** A too-long notice, as the computer's half sends it: the agent and the list, by hash. */
type FolderRulesNotice = (notice: { agentId: string; hash: string }, chatId?: string) => boolean;

let folderRulesToHome: FolderRulesNotice | undefined;

/**
 * Install the computer's half of the too-long notice (step W20), or take it back with
 * `undefined`. Unset, as on a Mac, the notice is raised here as today.
 *
 * @param next - {@link computerFolderRulesNotices}'s reporter.
 * @public Staged for W20 (DOR-5163): the computer's entry installs it.
 */
export function setFolderRulesNoticeReporter(next: FolderRulesNotice | undefined): void {
  folderRulesToHome = next;
}

/** The notice's producer, declared as this module loads so boot's check sees it (R4). */
const FOLDER_RULES = 'folder-rules-too-long';
recordProducer(FOLDER_RULES, ['notice']);

/**
 * The computer's half (spec `space-computer-contract` §5.7): the notice as a record on the
 * launch's run, still `starting`, for its home to raise. Its actor is the run's own agent, which
 * the home checks is the notice's (C13-3). With no chat or live run, or a run of another agent
 * (a room worktree handed to one), nothing is sent and the notice is raised here as today.
 *
 * @param warn - Where a notice that cannot be sent is said.
 * @param now - The computer's clock.
 * @public Staged for W20 (DOR-5163): the computer's entry installs it.
 */
export function computerFolderRulesNotices(
  warn: NoticeWarn,
  now?: () => number
): FolderRulesNotice {
  const report = runRecordProducer(FOLDER_RULES, ['notice'], warn, now);
  return ({ agentId, hash }, chatId) => {
    if (chatId === undefined) return false;
    return report(chatId, ({ runId, actor, at }) => {
      // Its home refuses a notice about another agent than the run's: keep it here instead.
      if (actor.kind !== 'agent' || actor.agentId !== agentId) {
        throw new Error('the run belongs to another agent');
      }
      return {
        kind: 'notice',
        actor,
        at,
        runId,
        chatId,
        notice: { notificationKind: 'agent.folder_rules_too_long', agentId, hash },
      };
    });
  };
}

/**
 * Merge a task's person-approved rules into this launch only (DOR-3637), with
 * the same protected-path denies a folder list gets, so an approved rule can
 * never reach the files that would grant every later session more. When those
 * denies cannot be built, none of the task's rules ride. An exact connector
 * read never rides: DorkOS enforces it per call (`approved-connector-reads.ts`,
 * DOR-4832), and the CLI could read it as the whole tool.
 *
 * @param launch - The turn and the launch it rides.
 */
function applyTaskApprovedAllow(launch: FolderAllowsLaunch): void {
  const rules = (launch.taskApprovedAllow ?? []).filter(
    (rule) => !isApprovedConnectorReadRule(rule)
  );
  if (rules.length === 0) return;
  const home = launch.home ?? launch.cwd;
  const deny = home
    ? selfGrantDenyRules({
        home,
        dorkHome: launch.dorkHome,
        accountRoot: launch.accountRoot,
        ownFolderOpen: launch.ownFolderOpen === true,
        grants: launch.grants,
      })
    : undefined;
  if (!deny) {
    logger.warn('[FolderAllows] Not applying task rules: a protected path cannot be named', {
      agentId: launch.agent?.id,
      rules: rules.length,
    });
    return;
  }
  mergeFolderAllows(launch.sdkOptions, rules, deny);
}

/**
 * Apply the agent's own folder allow list to one launch. Only an approved list
 * rides, only into `settings.permissions.allow` (never `allowedTools`,
 * DOR-519), always beside its self-grant deny rules, only in the exact
 * registered home, and never on a teammate's turn. A task's own approved rules
 * ride first, on the same terms (DOR-3637).
 *
 * @param launch - The turn and the launch it rides.
 * @returns The status line to show first, when a Never ask chat should hear
 *   why it is refusing; otherwise `undefined`.
 */
export async function applyFolderAllowsToLaunch(
  launch: FolderAllowsLaunch
): Promise<StreamEvent | undefined> {
  const { sdkOptions, agent } = launch;
  applyTaskApprovedAllow(launch);
  const decision = await resolveFolderAllows(launch);
  if (decision.kind === 'none') return undefined;
  const agentId = agent?.id;
  if (decision.kind === 'applied') {
    const deny = launch.home
      ? selfGrantDenyRules({
          home: launch.home,
          dorkHome: launch.dorkHome,
          accountRoot: launch.accountRoot,
          ownFolderOpen: launch.ownFolderOpen === true,
          grants: launch.grants,
        })
      : undefined;
    if (!deny) {
      // A home, data folder or account path no rule can name exactly: the
      // list could reach the files that grant more, so none of it rides.
      logger.warn('[FolderAllows] Not applying: a protected path cannot be named in a rule', {
        agentId,
        hash: decision.hash,
      });
      return undefined;
    }
    mergeFolderAllows(sdkOptions, decision.rules, deny);
    logger.info('[FolderAllows] Applying the agent folder allow list', {
      agentId,
      hash: decision.hash,
      rules: decision.rules.length,
      dropped: decision.dropped,
    });
    return undefined;
  }
  logger.info('[FolderAllows] Not applying an unapproved agent folder allow list', {
    agentId,
    hash: decision.hash,
    state: decision.kind,
  });
  if (decision.kind === 'unshowable' && agent) {
    // No card can show it whole, so none is raised and it never applies. Say
    // so where only the person reads, once per list (DOR-4455).
    // On another computer it goes to its home; when it cannot, it is raised here.
    if (folderRulesToHome?.({ agentId: agent.id, hash: decision.hash }, launch.chatId)) {
      return undefined;
    }
    void notify('agent.folder_rules_too_long', {
      agentId: agent.id,
      agentName: agent.name,
      hash: decision.hash,
    }).catch((err: unknown) => {
      logger.warn('[FolderAllows] Could not tell the person a folder allow list is too long', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return undefined;
  }
  if (decision.kind !== 'waiting') return undefined;
  if (mayAskAboutFolderAllows(decision.request)) {
    void askForFolderAllows(runtimeAsks(), decision.request).catch((err: unknown) => {
      logger.warn('[FolderAllows] Could not ask about an agent folder allow list', {
        agentId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }
  // Never ask refuses what the list would have allowed; say why (DOR-3042).
  if (launch.neverAsk && firstTimeToldAbout(launch.chat, decision.request)) {
    const notice: StreamEvent = {
      type: 'system_status',
      data: { message: folderAllowsWaitingStatus(decision.request.agentName) },
    };
    launch.statusEvents?.push(notice);
    return notice;
  }
  return undefined;
}
