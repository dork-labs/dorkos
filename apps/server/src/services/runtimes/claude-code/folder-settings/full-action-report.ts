/**
 * The Activity line for something a Claude Code launch at Full autonomy did
 * that a launch below Full is held or refused for, as a `full_action` record
 * on the facts sink (spec `computer-side-starts-alone` §5.5, C23b part 3).
 *
 * The space side writes the row (`recordFullAction`), naming the agent from
 * its own directory by the record's actor, so this computer code imports no
 * Activity writer and nothing from `core/turn-power`. The record rides the
 * chat's live run, whose agent is the actor, or its runtime when the run has
 * no agent: the row then goes by the agent whose folder it runs in, else "An
 * agent". A launch with no live run (one only to stage a message) rides the
 * chat's last ended run. Only a chat whose record knows no run sends nothing:
 * that is logged once per chat, and the caller's next launch tries again.
 *
 * @module services/runtimes/claude-code/folder-settings/full-action-report
 */
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { logger } from '../../../../lib/logger.js';
import {
  recordProducer,
  runRecordProducer,
} from '../../../core/record-producer/record-producer.js';

/** What a Full launch did, the limit below Full, and any facts for the row. */
export type FullActionLine = Pick<
  ComputerRecordOf<'full_action'>,
  'actionId' | 'did' | 'limit' | 'summary' | 'facts'
>;

/** The producer, declared as this module loads so boot's check sees it (R4). */
const FULL_ACTIONS = 'claude-full-action';
recordProducer(FULL_ACTIONS, ['full_action']);

const report = runRecordProducer(
  FULL_ACTIONS,
  ['full_action'],
  (line, data) => logger.warn(line, data),
  undefined,
  { ended: 'stored' }
);

/**
 * Report one Full-autonomy line on the chat's live run. Never throws: a line
 * is never worth a launch.
 *
 * @param chatId - The chat the launch runs in.
 * @param line - What it did and the limit it went past.
 * @returns Whether the line was sent; not when the chat has had no run.
 */
export function reportFullAction(chatId: string, line: FullActionLine): boolean {
  return report(chatId, ({ runId, actor, at }) => ({
    kind: 'full_action',
    actor,
    at,
    runId,
    chatId,
    ...line,
  }));
}
