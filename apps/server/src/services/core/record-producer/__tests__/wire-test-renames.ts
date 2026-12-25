/**
 * A runtime's chat renames, applied as the boot's writer applies one it
 * accepted (`aliasTurnLevel`), for a test with no run record. Which renames
 * the space accepts is `runs/records/__tests__/chat-renamed.test.ts`'s to say.
 */
import { afterEach, beforeEach } from 'vitest';
import { aliasTurnLevel } from '../../turn-power/turn-levels.js';
import { setLiveRunRead, setRecordSinkSlot } from '../record-producer.js';

/** Apply every reported rename around each of a file's tests. */
export function wireTestRenames(): void {
  beforeEach(() => {
    setLiveRunRead(() => ({ runId: 'run-1', actor: { kind: 'runtime', runtime: 'claude-code' } }));
    setRecordSinkSlot({
      record: (record) => {
        if (record.kind === 'chat_renamed') aliasTurnLevel(record.fromChatId, record.toChatId);
      },
    });
  });
  afterEach(() => {
    setLiveRunRead(undefined);
    setRecordSinkSlot(undefined);
  });
}
