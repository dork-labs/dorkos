/** A chat that reports back to the chat that started it, over a database that outlives a restart. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi, type Mock } from 'vitest';
import {
  agents,
  createDb,
  runMigrations,
  sessionMetadata,
  sessionStartedBy,
  type Db,
} from '@dorkos/db';
import type { ChatReportBackDeps } from '../chat-report-back.js';

export const AT = '2026-11-20T12:00:00.000Z';
export const PATH = '/agents/river';
export const MARKS = {
  outsider: true as const,
  teammate: [{ roomId: 'space', authorId: 'a-teammate' }],
};

let home: string | undefined;
const handles: Db[] = [];

/** Close every database the last fixture opened and remove its folder. */
export function closeReportFixture(): void {
  for (const db of handles.splice(0)) if (db.$client.open) db.$client.close();
  if (home) rmSync(home, { recursive: true, force: true });
}

/** One started chat (`child`) and the chat it reports to (`parent`); `open` is a restart. */
export function fixture(): { db: Db; open: () => Db; send: Mock; deps: ChatReportBackDeps } {
  home = mkdtempSync(join(tmpdir(), 'report-restart-'));
  const file = join(home, 'reports.sqlite');
  const open = () => {
    const db = createDb(file);
    handles.push(db);
    runMigrations(db);
    return db;
  };
  const db = open();
  db.insert(agents)
    .values({
      id: 'river',
      name: 'river',
      runtime: 'claude-code',
      projectPath: PATH,
      registeredAt: AT,
      updatedAt: AT,
    })
    .run();
  for (const sessionId of ['child', 'parent'])
    db.insert(sessionMetadata)
      .values({
        sessionId,
        runtime: 'claude-code',
        agentPath: PATH,
        launchOrigin: 'interactive',
        createdAt: AT,
      })
      .run();
  db.insert(sessionStartedBy)
    .values({
      sessionId: 'child',
      kind: 'chat',
      startedBySessionId: 'parent',
      reportBack: true,
      createdAt: AT,
    })
    .run();
  const send = vi
    .fn()
    .mockResolvedValue({ messageId: 'one-report', chatId: 'parent', status: 'queued' });
  const deps: ChatReportBackDeps = {
    service: { send },
    store: { listStopsOf: () => [], latestInterruptFrom: () => undefined },
    reportTargetOf: () => ({ parentSessionId: 'parent' }),
    agentPathOf: async () => PATH,
    marksOfTurn: () => MARKS,
    holdsBackgroundWork: async () => true,
    statusOf: () => null,
    history: async () => [
      {
        id: 'last-answer',
        role: 'assistant',
        content: 'The waiting work is ready.',
        timestamp: AT,
      },
    ],
    delay: async () => {},
    later: () => {},
    now: () => Date.parse(AT),
  };
  return { db, open, send, deps };
}
