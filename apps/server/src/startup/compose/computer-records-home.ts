/**
 * What the computer side leaves on record about its turns and its own disk,
 * sent to its home (spec `space-computer-contract` §5.7, step W20 S4a): each
 * writer slot the computer's code reports through, filled with a producer over
 * the outbox. On a Mac, startup fills the same slots with the space's own
 * writers (`startup/records/record-ports.ts`).
 *
 * A record about a turn names the chat's live run and the agent the home signed
 * that run for, since the home refuses one that names anybody else.
 *
 * @module startup/compose/computer-records-home
 */
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { UNWIRED_SPACE_TURNS } from '@dorkos/shared/space-turn-port';
import { logger } from '../../lib/logger.js';
import {
  setLiveRunRead,
  type LiveRunRead,
  type NoticeWarn,
} from '../../services/core/record-producer/record-producer.js';
import {
  heldTriggersHome,
  ownFolderChangesHome,
  packageHooksHome,
} from '../../services/core/record-producer/setup-records.js';
import { computerToolCalls } from '../../services/core/record-producer/tool-call-records.js';
import type { HomeTurnAnswers } from '../../services/core/runtime-seam/computer-space-turns.js';
import type { ComputerLink } from '../../services/core/session-relay/computer-link/computer-dialer.js';
import { flushPackageHookReports } from '../../services/harness/package-hook-reports.js';
import {
  computerFolderRulesNotices,
  setFolderRulesNoticeReporter,
} from '../../services/runtimes/claude-code/folder-settings/launch-folder-allows.js';
import { setOwnFolderWriter } from '../../services/runtimes/claude-code/folder-settings/own-folder-watch.js';
import {
  createProjectConfigHomeWriter,
  setProjectConfigActivity,
} from '../../services/runtimes/codex/app-server/project-config-activity.js';
import {
  createPluginRestartHomeWriter,
  setPluginRestartActivity,
} from '../../services/runtimes/opencode/messaging/project-plugin-recheck.js';
import {
  computerLaunchChanges,
  setLaunchChangeReporter,
} from '../../services/session/launch/launch-audit.js';
import { setTurnHeldSink } from '../../services/session/turn-port/pause/turn-held.js';
import { chatTurnRunOf } from '../../services/session/turn-port/live-runs.js';

/** The part of the link the records are named from. */
type NamedFrom = {
  turns: Pick<ComputerLink['turns'], 'get' | 'agentOf'>;
  agents: Pick<ComputerLink['agents'], 'placementOf'>;
};

/** What fills the turn port, and how to take the slots back. */
export interface RecordsHome {
  /** The turn port's answers, its records sent home and every other still closed. */
  spaceTurns: HomeTurnAnswers;
  /** Save what is still owed a record, then empty every slot this filled. */
  close(): void;
}

/** A chat's live run, or its last one, and who acts in it, from the runs held for the home. */
function liveRunReadHere({ turns }: NamedFrom): LiveRunRead {
  return (chatId) => {
    const entry = chatTurnRunOf(chatId);
    if (entry === undefined) return undefined;
    const ended = entry.ended ? { ended: true as const } : {};
    const agentId = turns.agentOf(entry.runId);
    if (agentId !== undefined)
      return { runId: entry.runId, actor: { kind: 'agent', agentId }, ...ended };
    const runtime = turns.get(entry.runId)?.runtime;
    if (runtime === undefined) return undefined;
    return { runId: entry.runId, actor: { kind: 'runtime', runtime }, ...ended };
  };
}

/** The agent whose home a folder is, by the folder this computer chose for it. */
function agentAtHere({ agents }: NamedFrom): (home: string) => Promise<string | undefined> {
  const real = (folder: string) => realpath(folder).catch(() => path.resolve(folder));
  return async (home) => {
    const at = await real(home);
    const agentId = path.basename(path.dirname(at));
    const placed = await agents.placementOf(agentId);
    return placed && (await real(placed.homePath)) === at ? agentId : undefined;
  };
}

/**
 * Fill the slots with producers that send each record home.
 *
 * @param link - The runs held for the home, and the agents it placed here.
 */
export function composeRecordsHome(link: NamedFrom): RecordsHome {
  const warn: NoticeWarn = (line, data) => logger.warn(line, data);
  setLiveRunRead(liveRunReadHere(link));
  setOwnFolderWriter(ownFolderChangesHome(agentAtHere(link), warn));
  setLaunchChangeReporter(computerLaunchChanges(warn));
  setProjectConfigActivity(createProjectConfigHomeWriter(warn));
  setPluginRestartActivity(createPluginRestartHomeWriter(warn));
  setFolderRulesNoticeReporter(computerFolderRulesNotices(warn));
  setTurnHeldSink(heldTriggersHome());
  return {
    spaceTurns: {
      ...UNWIRED_SPACE_TURNS,
      toolCalls: computerToolCalls(warn),
      recordPackageHooks: packageHooksHome(warn),
    },
    close: () => {
      flushPackageHookReports();
      setLiveRunRead(undefined);
      setOwnFolderWriter(undefined);
      setLaunchChangeReporter(undefined);
      setProjectConfigActivity(undefined);
      setPluginRestartActivity(undefined);
      setFolderRulesNoticeReporter(undefined);
      setTurnHeldSink(undefined);
    },
  };
}
