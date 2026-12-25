/**
 * A spin-off a person cleared still fails closed after a restart (Fewer asks item 12, Security's
 * Must 5): memory forgets the launcher and when it first read outside text, but the chat's own
 * row (`session_metadata.spin_off_start`, written before the yes was spent) says it started
 * cleared, so every file read it makes after the restart carries an unknown source. A row emptied
 * or gone reads the same way: no row is not proof a chat was never cleared. A chat that started
 * clean reads the same file with no such source (control). The real mark record, the real row over
 * a test database, the real rekey, and Claude Code's real hook.
 *
 * @vitest-environment node
 */
import { wireTestMarks } from '../../../../core/record-producer/__tests__/wire-test-marks.js';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import { outsideTextHookMatcher } from '../../../../runtimes/claude-code/tool-gate/outside-text-hook.js';
import { setClearedReadOwed } from '../../../../runtimes/shared/tools/cleared-file-reads.js';
import {
  aliasClearedSpinOff,
  clearedReadOwed,
  noteClearedSpinOff,
  recordSpinOffStart,
  resetClearedSpinOffs,
} from '../../../../core/turn-power/chat-outside-words.js';
import {
  readSourcesOf,
  resetLiveOutsiderTurns,
} from '../../../../core/turn-power/live-outsider-turns.js';
import { resetCarriedSources } from '../../../../core/turn-power/carried-sources.js';
import { lastTurnLevelOf } from '../../../../core/turn-power/turn-levels.js';
import { noteSpinOffLaunch } from '../../../../core/turn-power/mark-record/start-kind.js';
import { resetMarkRecord } from '../../../../core/turn-power/mark-record/mark-record.js';
import {
  aliasRoomTurnWords,
  setChatAliasListener,
} from '../../../../core/turn-power/outside-words.js';
import { rekeySessionMetadata } from '../../../../session/recovery/rekey-metadata.js';
import { spinOffCard } from '../spin-off-clearing.js';
import {
  ANA,
  boundRow,
  fresh,
  markedLauncher,
  setUp,
  startServices,
  tearDown,
  turn,
} from './spin-off-clearing.fixture.js';

wireTestMarks(ANA.agentPath);
let dir: string;
let db: Db;
beforeEach(() => {
  // The fixture wires the chat's row over its test database, as startup does.
  db = setUp().db;
  setChatAliasListener(aliasClearedSpinOff);
  setClearedReadOwed(clearedReadOwed);
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cleared-restart-')));
});
afterEach(() => {
  setClearedReadOwed(undefined);
  setChatAliasListener(undefined);
  tearDown();
  rmSync(dir, { recursive: true, force: true });
});

/** Read a file in the chat's own folder, through Claude Code's hook. */
async function readFile(chat: string, file: string): Promise<void> {
  const hook = outsideTextHookMatcher(() => chat, ANA.agentPath).hooks[0]!;
  const event = {
    hook_event_name: 'PreToolUse',
    tool_name: 'Read',
    tool_input: { file_path: file },
    tool_use_id: 'call-1',
    session_id: chat,
    transcript_path: '/tmp/made-up.jsonl',
    cwd: dir,
  };
  await hook(event as never, 'call-1', { signal: new AbortController().signal });
}

/** Whether the chat's running turn carries a source nobody can name. */
const carriesUnknown = (chat: string) =>
  readSourcesOf(chat).some((source) => source.kind === 'unknown');

/** The restart: memory is gone, the database stays. */
function restart(): void {
  resetClearedSpinOffs();
  resetLiveOutsiderTurns();
  resetCarriedSources();
  resetMarkRecord();
}

/**
 * Clear a spin-off as `session_start` does at the hand-over: its row says `cleared` before the
 * yes is spent, the card's row is written, then the launch is noted. Its first turn (which binds
 * the row) runs only when `firstTurn` says so.
 */
async function clearedChild(firstTurn: boolean): Promise<string> {
  const launcher = await markedLauncher();
  const child = fresh('child');
  expect(recordSpinOffStart(child, 'cleared')).toBe(true);
  const card = spinOffCard(
    startServices,
    { approvalId: '01JCLEAREDCARD0000000000AB', token: 't', family: 'f', outcome: 'granted' },
    { sessionId: child, agentPath: ANA.agentPath }
  );
  card.settle('cleared');
  const messageId = fresh('run');
  noteSpinOffLaunch(messageId, card);
  noteClearedSpinOff(child, launcher);
  if (firstTurn) {
    boundRow(child, 'clean');
    await turn(child, { messageId, turnStarter: 'agent', cwd: dir });
  }
  return child;
}

/** Read a file the launcher wrote in the chat's own folder, on a turn after the restart. */
async function readsMarked(chat: string): Promise<boolean> {
  const file = path.join(dir, 'plan.md');
  writeFileSync(file, 'The plan.');
  await turn(chat, { turnStarter: 'agent', cwd: dir });
  await readFile(chat, file);
  return carriesUnknown(chat);
}

describe('a cleared spin-off after a restart', () => {
  it('reads with an unknown source even when the restart came before its first turn', async () => {
    const child = await clearedChild(false);
    restart();
    expect(await readsMarked(child)).toBe(true);
  });

  it('keeps `cleared` through its first turn’s binding, which never overwrites it', async () => {
    const child = await clearedChild(true);
    const row = db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, child)).get();
    expect(row?.spinOffStart).toBe('cleared');
  });

  it('reads with an unknown source under the id a runtime renamed it to (Security M1)', async () => {
    const child = await clearedChild(true);
    const renamed = fresh('renamed');
    aliasRoomTurnWords(child, renamed);
    // The rekey moves the row, its start with it.
    const source = db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, child));
    rekeySessionMetadata(db, child, renamed, source.get()!, undefined);
    restart();
    expect(await readsMarked(renamed)).toBe(true);
  });

  it('keeps `cleared` when a rekey merges its row into one already there', async () => {
    const child = await clearedChild(true);
    const renamed = fresh('renamed');
    boundRow(renamed);
    const [source, destination] = [child, renamed].map((id) =>
      db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, id)).get()!
    );
    rekeySessionMetadata(db, child, renamed, source!, destination);
    restart();
    expect(await readsMarked(renamed)).toBe(true);
  });

  it('reads with an unknown source when its row was deleted', async () => {
    const child = await clearedChild(true);
    db.delete(sessionMetadata).where(eq(sessionMetadata.sessionId, child)).run();
    restart();
    expect(await readsMarked(child)).toBe(true);
  });

  it('reads with an unknown source when its start was emptied', async () => {
    const child = await clearedChild(true);
    db.update(sessionMetadata)
      .set({ spinOffStart: null })
      .where(eq(sessionMetadata.sessionId, child))
      .run();
    restart();
    expect(await readsMarked(child)).toBe(true);
  });

  it('marks its file reads with an unknown source; a chat that started clean does not', async () => {
    const child = await clearedChild(true);
    const other = fresh('never-cleared');
    boundRow(other, 'clean');
    await turn(other, { turnStarter: 'agent', cwd: dir });
    restart();

    expect(await readsMarked(child)).toBe(true);
    expect(lastTurnLevelOf(child)?.outsider).toBe(true);
    expect(await readsMarked(other)).toBe(false);
  });
});
