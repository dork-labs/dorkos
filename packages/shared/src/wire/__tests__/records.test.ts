/**
 * The report frames (spec `space-computer-contract` §5.7, proof O2): each
 * round-trips through JSON unchanged, and refuses what it does not name.
 */
import { describe, expect, it } from 'vitest';
import { RelayCallSchema } from '../../session-relay-agent-computer.js';
import {
  AsksRaiseCallSchema,
  RecordsPutCallSchema,
  RunFactCallSchema,
  WIRE_REPORT_MAX_BYTES,
} from '../records.js';
import { WireRunFactSchema } from '../turns.js';

const ID = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WM';
const RUN = '01HZY8X3K7Q4M2N6P9R5T1V0WN';

const put = {
  op: 'records.put',
  id: ID,
  bootId: BOOT,
  record: { kind: 'beat_noted', chatId: 'c' },
};
const fact = { op: 'run.fact', id: ID, bootId: BOOT, fact: { kind: 'delivered', runId: RUN } };

describe('report frames', () => {
  it.each([
    ['records.put', RecordsPutCallSchema, put],
    ['run.fact', RunFactCallSchema, fact],
  ] as const)('%s round-trips, and rides a call', (_op, schema, body) => {
    expect(schema.parse(JSON.parse(JSON.stringify(body)))).toEqual(body);
    expect(RelayCallSchema.parse(body)).toEqual(body);
  });

  it.each([
    ['a field it does not name', { ...put, hostId: 'dork:host:x' }],
    ['an id that is not a ULID', { ...put, id: 'not-a-ulid' }],
    ['a record past its size', { ...put, record: { text: 'x'.repeat(WIRE_REPORT_MAX_BYTES) } }],
  ])('refuses %s', (_case, body) => {
    expect(RecordsPutCallSchema.safeParse(body).success).toBe(false);
  });

  it('an ask round-trips, rides a call, and refuses a field it does not name', () => {
    const ask = {
      op: 'asks.raise',
      id: ID,
      ask: {
        kind: 'repo_config',
        request: {
          kind: 'hooks',
          digest: 'd1',
          names: ['pre-commit'],
          detail: 'echo hi',
          cwd: '/w',
        },
      },
    };
    expect(AsksRaiseCallSchema.parse(JSON.parse(JSON.stringify(ask)))).toEqual(ask);
    expect(RelayCallSchema.parse(ask)).toEqual(ask);
    expect(AsksRaiseCallSchema.safeParse({ ...ask, bootId: BOOT }).success).toBe(false);
  });

  it('a bound fact is never another computer’s', () => {
    expect(WireRunFactSchema.safeParse({ kind: 'delivered', runId: RUN }).success).toBe(true);
    expect(
      WireRunFactSchema.safeParse({
        kind: 'bound',
        sessionId: 'c',
        turnBindingId: 'b',
        agentId: ID,
        openedAt: 1,
      }).success
    ).toBe(false);
  });
});
