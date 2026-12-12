/**
 * How a rekey reports the space side's rows (spec `computer-side-starts-alone`
 * §5.5, step C13): one `chat_rekeyed` record. A plain rekey never fails on it;
 * a required one cannot go on without it (security S3).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { RecordSinkMissingError } from '../../../core/record-producer/record-producer.js';
import { setTurnFactsSink, type TurnFactsSink } from '../../turn-port/facts.js';
import { reportChatRekey, reportRequiredChatRekey } from '../rekey-moves.js';

afterEach(() => setTurnFactsSink(undefined));

function sinkOf(record: (r: ComputerRecord) => void): void {
  setTurnFactsSink({
    report: () => undefined,
    dispatcher: {} as TurnFactsSink['dispatcher'],
    record,
    takes: () => true,
  });
}

describe('a rekey’s chat_rekeyed record', () => {
  it('names both ids, the runtime as actor, and whether it is required', () => {
    const seen: ComputerRecord[] = [];
    sinkOf((r) => seen.push(r));
    reportChatRekey('from', 'to', 'claude-code');
    reportRequiredChatRekey('old', 'new', 'claude-code');
    expect(seen).toMatchObject([
      { kind: 'chat_rekeyed', actor: { kind: 'runtime', runtime: 'claude-code' } },
      { kind: 'chat_rekeyed', fromChatId: 'old', toChatId: 'new', required: true },
    ]);
    expect(seen[0]).toMatchObject({ fromChatId: 'from', toChatId: 'to', required: false });
  });

  it('a plain rekey goes on when the record cannot be written', () => {
    sinkOf(() => {
      throw new Error('refused');
    });
    expect(() => reportChatRekey('from', 'to', 'claude-code')).not.toThrow();
  });

  it('a required rekey throws with no sink, so it never goes on unchecked', () => {
    expect(() => reportRequiredChatRekey('from', 'to', 'claude-code')).toThrow(
      RecordSinkMissingError
    );
  });

  it('a required rekey throws when the space refuses it', () => {
    const refuse = vi.fn(() => {
      throw new Error('Recovery destination is independently occupied.');
    });
    sinkOf(refuse);
    expect(() => reportRequiredChatRekey('from', 'to', 'claude-code')).toThrow(/occupied/);
  });
});
