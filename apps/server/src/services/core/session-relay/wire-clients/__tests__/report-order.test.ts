/**
 * The order an agent computer's reports reach its outbox in, once a disk that
 * took nothing works again (W20 S4a): its home refuses a record about a run it
 * never heard start, and most records about one that is over. The link is the
 * real one, over a real database; nothing dials.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { asc, computerOutbox, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { composeComputerLink, type ComputerLink } from '../../computer-link/computer-dialer.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const CHAT = 'chat-tide';

let dorkHome: string;
let db: Db;
let link: ComputerLink;

beforeEach(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'report-order-'));
  db = createTestDb();
  link = composeComputerLink({
    dorkHome,
    db,
    runtimes: { registered: () => ['test-mode'], defaultType: () => 'test-mode' },
    registry: {} as Parameters<typeof composeComputerLink>[0]['registry'],
    turns: {
      chatKeyOf: (id: string) => id,
      asksOf: () => [],
      cwdOf: () => undefined,
      runtimes: () => [],
    } as unknown as Parameters<typeof composeComputerLink>[0]['turns'],
    pauses: { hold: () => undefined, lift: () => undefined },
    settings: {} as Parameters<typeof composeComputerLink>[0]['settings'],
    endChatsUnder: async () => undefined as never,
  });
});

afterEach(() => {
  link.close();
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

/** One tool call of the run, as a record. */
const call = (toolCallId: string) =>
  link.reports.record({
    kind: 'tool_use',
    actor: { kind: 'runtime', runtime: 'test-mode' },
    at: 1_800_000_000_000,
    runId: RUN,
    chatId: CHAT,
    entry: {
      via: 'tool_call',
      runtime: 'test-mode',
      toolCallId,
      name: 'shell',
      input: '{}',
      outcome: 'ok',
    },
  });

it.each([
  ['', []],
  [', another call made since', ['b']],
])(
  'is the start of a turn its runtime opened, then its records, then its end%s',
  (_when, later) => {
    db.$client.exec(`CREATE TRIGGER no_room BEFORE INSERT ON computer_outbox
      BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`);
    const started = {
      kind: 'started',
      runId: RUN,
      sessionId: CHAT,
      openedBy: 'runtime',
      runtime: 'test-mode',
      runtimeTurnRef: 1,
    } as const;
    expect(() => link.reports.report(started)).toThrow();
    call('a');
    db.$client.exec('DROP TRIGGER no_room');
    for (const id of later) call(id);
    link.reports.report({ kind: 'ended', runId: RUN, ending: 'completed' });

    const rows = db.select().from(computerOutbox).orderBy(asc(computerOutbox.id)).all();
    expect(rows.map((row) => JSON.parse(row.body) as unknown)).toMatchObject([
      { kind: 'started' },
      ...['a', ...later].map((toolCallId) => ({ kind: 'tool_use', entry: { toolCallId } })),
      { kind: 'ended' },
    ]);
  }
);
