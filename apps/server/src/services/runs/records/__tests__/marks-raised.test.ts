/**
 * A runtime's own read, from the computer-side reporter to the space's mark (spec
 * `computer-side-starts-alone` §5.5, C23b part 3, ruling A): the run names the chat and the agent,
 * the run's state never keeps a mark out, another computer's claims of trust are dropped, and a mark
 * that was not placed is an error its caller turns into a refusal.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { RunStatus } from '@dorkos/shared/turn-port';
import {
  setLiveRunRead,
  setRecordSinkSlot,
} from '../../../core/record-producer/record-producer.js';
import {
  reportClearedRead,
  reportOutsideRead,
  reportReadEnded,
} from '../../../runtimes/shared/policy/mark-report.js';
import { setOutsideTextPort } from '../../../core/turn-power/mark-record/outside-text-switch.js';
import { markRunningTurnOutsider, marksOf } from '../../../core/turn-power/turn-levels.js';
import { noteChainOriginAtStart } from '../../../core/turn-power/turn-start-marks.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { mintComputerRecordFrom, mintLocalRecordFrom, type RecordFrom } from '../from.js';
import { createRecordWriters, resetRecordPorts, setRecordPorts } from '../index.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const EPOCH = '01BOOTEPOCH000000000000000';
const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const CHAT = 'chat-reads';
const HOME = '/agents/demo';
const WEB: ReadMarkSource = { kind: 'web', tool: 'WebFetch', host: 'example.com' };

let db: Db;
let runId: string;
let from: RecordFrom;
const outsider = vi.fn();
const readEnded = vi.fn();
const clearedRead = vi.fn();

const set = (change: Partial<typeof turnRuns.$inferInsert>) =>
  db.update(turnRuns).set(change).where(eq(turnRuns.id, runId)).run();

beforeEach(() => {
  db = createTestDb();
  const store = new RunStore(db, { epoch: EPOCH });
  runId = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null }).id;
  set({ status: 'running', agentId: AGENT, runtime: 'claude-code', ownerEpoch: EPOCH });
  from = mintLocalRecordFrom();
  const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  setRecordSinkSlot({ record: (record) => void writers.write(record, from) });
  setLiveRunRead(() => ({ runId, actor: { kind: 'agent', agentId: AGENT } }));
  vi.clearAllMocks();
  setRecordPorts({
    agentOf: () => ({ name: 'Demo', path: HOME }),
    outsider,
    readEnded,
    clearedRead,
  });
});

afterEach(() => {
  setRecordSinkSlot(undefined);
  setLiveRunRead(undefined);
  resetRecordPorts();
});

describe('a runtime’s own read', () => {
  it.each<RunStatus>(['starting', 'running', 'settled'])(
    'marks the run’s own chat and agent, in a run that is %s',
    (status) => {
      set({ status });
      reportOutsideRead('any-id-the-runtime-uses', WEB, 'call-1');
      reportReadEnded('any-id-the-runtime-uses', 'call-1');
      reportClearedRead('any-id-the-runtime-uses');
      expect(outsider.mock.calls).toEqual([[CHAT, HOME, WEB, 'call-1']]);
      expect(readEnded.mock.calls).toEqual([[CHAT, 'call-1']]);
      expect(clearedRead.mock.calls).toEqual([[CHAT, HOME]]);
    }
  );

  it('goes by the agent whose folder an owner’s chat runs in, by this Mac’s record alone', () => {
    const chatFolderAgent = vi.fn(() => ({ path: HOME }));
    setRecordPorts({ chatFolderAgent });
    set({ agentId: null });
    setLiveRunRead(() => ({ runId, actor: { kind: 'runtime', runtime: 'claude-code' } }));
    reportOutsideRead(CHAT, WEB);
    reportClearedRead(CHAT);
    expect(chatFolderAgent).toHaveBeenCalledWith(CHAT);
    expect(outsider.mock.calls).toEqual([[CHAT, HOME, WEB, undefined]]);
    expect(clearedRead.mock.calls).toEqual([[CHAT, HOME]]);
    from = mintComputerRecordFrom(HOST, BOOT);
    set({ ownerEpoch: remoteRunOwner(HOST, BOOT) });
    reportOutsideRead(CHAT, WEB);
    expect(outsider.mock.calls.at(-1)![1]).toBeUndefined();
  });

  it('goes by who its chat launched as', () => {
    const [readers, readByAny] = [vi.fn(), vi.fn()];
    setRecordPorts({ readers, readByAny });
    for (const answer of [[undefined], ['/agents/launched'], undefined]) {
      readers.mockReturnValue(answer);
      reportOutsideRead(CHAT, WEB);
      reportClearedRead(CHAT);
    }
    expect(readers).toHaveBeenCalledWith(CHAT);
    const homes = [undefined, '/agents/launched', HOME];
    expect(outsider.mock.calls.map(([, home]) => home)).toEqual(homes);
    expect(clearedRead.mock.calls.map(([, home]) => home)).toEqual(homes);
    expect(readByAny).not.toHaveBeenCalled();
    readers.mockReturnValue(homes);
    reportOutsideRead(CHAT, WEB);
    expect(readByAny.mock.calls).toEqual([[CHAT, homes, WEB]]);
  });

  it('follows that agent’s own Outside text setting, as when the launch passed its home', () => {
    const chat = randomUUID();
    db.update(turnRuns).set({ sessionId: chat, agentId: null }).where(eq(turnRuns.id, runId)).run();
    setLiveRunRead(() => ({ runId, actor: { kind: 'runtime', runtime: 'claude-code' } }));
    setRecordPorts({
      outsider: (id, home, source) => markRunningTurnOutsider(id, home, source),
      chatFolderAgent: () => ({ path: HOME }),
    });
    setOutsideTextPort({ stopAt: (home) => (home === HOME ? 'off' : 'ask') });
    try {
      noteChainOriginAtStart(chat, undefined, { asks: 'never', reach: 'everything' });
      reportOutsideRead(chat, WEB);
      expect(marksOf(chat, undefined).outsider).toBeUndefined();
      setOutsideTextPort({ stopAt: () => 'ask' });
      reportOutsideRead(chat, WEB);
      expect(marksOf(chat, undefined).outsider).toBe(true);
    } finally {
      setOutsideTextPort(undefined);
    }
  });

  it('keeps this Mac’s own claims, and drops the ones another computer makes', () => {
    const claims = { ...WEB, soleHost: true } as ReadMarkSource;
    const file: ReadMarkSource = {
      kind: 'file-place',
      tool: 'Read',
      place: 'room-attachments',
      path: '/agents/demo/seeds.txt',
    };
    reportOutsideRead(CHAT, claims);
    expect(outsider.mock.calls.at(-1)![2]).toEqual(claims);
    from = mintComputerRecordFrom(HOST, BOOT);
    set({ ownerEpoch: remoteRunOwner(HOST, BOOT) });
    reportOutsideRead(CHAT, claims);
    expect(outsider.mock.calls.at(-1)![2]).toEqual(WEB);
    reportOutsideRead(CHAT, file);
    expect(outsider.mock.calls.at(-1)![2]).toEqual({
      kind: 'file-place',
      tool: 'Read',
      place: 'room-attachments',
    });
  });

  it('marks as an unknown source when what it read cannot be put in a record', () => {
    reportOutsideRead(CHAT, { ...WEB, host: 'x'.repeat(5_000) });
    expect(outsider.mock.calls).toEqual([[CHAT, HOME, { kind: 'unknown' }, undefined]]);
  });

  it.each<[string, () => void]>([
    ['no run is known for the chat', () => setLiveRunRead(() => undefined)],
    ['the run is another computer’s', () => set({ ownerEpoch: remoteRunOwner(HOST, BOOT) })],
    ['nothing hears records', () => setRecordSinkSlot(undefined)],
    [
      'the space’s writer fails',
      () =>
        outsider.mockImplementationOnce(() => {
          throw new Error('disk I/O error');
        }),
    ],
  ])('throws when %s, so the text is kept from the turn', (_what, breakIt) => {
    breakIt();
    expect(() => reportOutsideRead(CHAT, WEB)).toThrow('could not be marked');
  });
});
