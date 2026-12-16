/**
 * A runtime's project config line, sent to this computer's home (spec
 * `space-computer-contract` §5.7, step W14): Codex loading a trusted folder's
 * own `.codex/config.toml` (`codex/app-server/project-config-activity.ts`), and
 * OpenCode restarting because a folder gained its own plugins
 * (`opencode/messaging/project-plugin-recheck.ts`).
 *
 * Each already writes through a slot of its own, today's Activity writer on a
 * Mac. On a computer whose home is another computer, the computer's entry
 * (step W20) installs the half built here instead: a `project_config_seen`
 * record on the chat's live run, its actor the run's own, carrying a kind, the
 * folder, a count and a digest of the file list, never a word. The home writes
 * the line in its own words. A line with no chat, or no live run, is not sent.
 *
 * @module services/runtimes/project-config-report
 */
import { createHash } from 'node:crypto';
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import {
  recordProducer,
  runRecordProducer,
  type NoticeWarn,
} from '../core/record-producer/record-producer.js';

/** The most files or folders a record counts. */
const MAX_COUNT = 64;

/** The lines' producer, declared as this module loads so boot's check sees it (R4). */
const PROJECT_CONFIG = 'project-config';
recordProducer(PROJECT_CONFIG, ['project_config_seen']);

/** One project config line, as its producer has it. */
export interface ProjectConfigLine {
  /** The chat whose turn saw it; none, and nothing is sent. */
  chatId?: string;
  /** The folder the line is about. */
  folder: string;
  /** The config files (Codex) or plugin folders (OpenCode), by path. */
  files: readonly string[];
}

/**
 * The computer's half of a runtime's project config slot, for its entry to
 * install (step W20).
 *
 * @param activityKind - Which runtime's line it is.
 * @param warn - Where a line that cannot be sent is said.
 * @param now - The computer's clock.
 * @returns Report one line as a record on its chat's live run, answering whether it was sent.
 */
export function computerProjectConfigLines(
  activityKind: ComputerRecordOf<'project_config_seen'>['activityKind'],
  warn: NoticeWarn,
  now?: () => number
): (line: ProjectConfigLine) => boolean {
  const report = runRecordProducer(PROJECT_CONFIG, ['project_config_seen'], warn, now);
  return ({ chatId, folder, files }) => {
    if (chatId === undefined || files.length === 0) return false;
    const filesDigest = createHash('sha256')
      .update([...files].sort().join('\n'))
      .digest('hex');
    return report(chatId, ({ runId, actor, at }) => ({
      kind: 'project_config_seen',
      actor,
      at,
      runId,
      chatId,
      activityKind,
      folder,
      fileCount: Math.min(files.length, MAX_COUNT),
      filesDigest,
    }));
  };
}
