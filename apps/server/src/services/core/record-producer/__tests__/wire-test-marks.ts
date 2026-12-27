/**
 * A runtime's reads, marked as the boot's writer marks an accepted `mark_raised` record
 * (`startup/records/record-ports.ts`), for a test with no run record. Which records the space accepts
 * is `runs/records/__tests__/marks-raised.test.ts`'s to say.
 */
import { afterEach, beforeEach } from 'vitest';
import type { ComputerRecord, ReadMarkSource } from '@dorkos/shared/computer-records';
import { clearedReadOwed } from '../../turn-power/chat-outside-words.js';
import { endRuntimeRead, markRuntimeRead } from '../../turn-power/mark-record/tied-reads.js';
import { aliasTurnLevel, markRunningTurnOutsider } from '../../turn-power/turn-levels.js';
import { setLiveRunRead, setRecordSinkSlot } from '../record-producer.js';

/** Which chat the last live-run read was asked about: a read's record names only its run. */
let asked = '';

/** Apply one record the way boot's ports do. */
function apply(record: ComputerRecord, agentPath: string | undefined): void {
  if (record.kind === 'chat_renamed') aliasTurnLevel(record.fromChatId, record.toChatId);
  if (record.kind !== 'mark_raised') return;
  const { raised } = record;
  if (raised.mark === 'outsider') {
    const source = (raised.source ?? { kind: 'unknown' }) as ReadMarkSource;
    markRuntimeRead(markRunningTurnOutsider, asked, agentPath, source, raised.callId);
  } else if (raised.mark === 'read_ended') {
    endRuntimeRead(markRunningTurnOutsider, asked, raised.callId);
  } else if (raised.mark === 'cleared_read') {
    for (const source of clearedReadOwed(asked)?.sources ?? [{ kind: 'unknown' as const }]) {
      markRunningTurnOutsider(asked, agentPath, source);
    }
  }
}

/**
 * Apply every reported read and rename around each of a file's tests.
 *
 * @param agentPath - The home of the agent every chat runs as, when it has one.
 */
export function wireTestMarks(agentPath?: string): void {
  beforeEach(() => {
    setLiveRunRead((chatId) => {
      asked = chatId;
      return {
        runId: '01JTESTRXN0000000000000000',
        actor: { kind: 'runtime', runtime: 'claude-code' },
      };
    });
    setRecordSinkSlot({ record: (record) => apply(record, agentPath) });
  });
  afterEach(() => {
    setLiveRunRead(undefined);
    setRecordSinkSlot(undefined);
  });
}
