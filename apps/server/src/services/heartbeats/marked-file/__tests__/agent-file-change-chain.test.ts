/**
 * A heartbeat that runs from a `HEARTBEAT.md` carries what the chat that changed it carried, as a
 * chat message carries its sender's. What is real here, and what is a stand-in: `agent-file-world.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { auditEvents } from '@dorkos/db';
import { heartbeatMarks } from '../../../../startup/records/agent-file-wiring.js';
import {
  AFTER,
  BEFORE,
  FILE,
  JUNO,
  beat,
  boundAfterRestart,
  db,
  editTurn,
  fileRows,
  home,
  readTurn,
  setTrusted,
  start,
  stop,
} from './agent-file-world.js';

afterEach(stop);

const WAYS = ['a file tool', 'the shell', 'update_agent'] as const;

describe('a heartbeat run from a HEARTBEAT.md an agent changed', () => {
  beforeEach(() => start());

  it.each(
    (['read outside text', 'started by a guest'] as const).flatMap((from) =>
      WAYS.map((way) => [from, way] as const)
    )
  )('changed by a turn that %s, with %s: an outside send is held', async (from, way) => {
    const edit = await editTurn(from, way);
    expect(edit.landed).toBe(true);
    const [changed] = fileRows();
    expect(changed).toMatchObject({
      actorId: JUNO,
      sessionId: edit.chat,
      targetId: `${JUNO}/HEARTBEAT.md`,
    });

    const cause = db
      .select()
      .from(auditEvents)
      .all()
      .find((row) => row.action === 'turn.marked' && row.sessionId === edit.chat);
    expect(changed!.links).toContain(cause!.id);

    const next = await beat();
    expect(next.hasStep).toBe(true);
    expect(next.send).toBe('held for outside text');
    expect(JSON.stringify(next.row)).toContain('a marked HEARTBEAT.md');
    expect(next.row?.links).toContain(changed!.id);
  });

  it.each(
    (['clean', 'read a trusted source'] as const).flatMap((from) =>
      WAYS.map((way) => [from, way] as const)
    )
  )('changed by a turn that was %s, with %s: an outside send is allowed', async (from, way) => {
    expect((await editTurn(from, way)).landed).toBe(true);
    expect(fileRows()).toHaveLength(1);
    const next = await beat();
    expect(next.hasStep).toBe(true);
    expect(next.send).toBe('allowed');
    expect(JSON.stringify(next.row)).not.toContain('a marked HEARTBEAT.md');
  });

  it('carries a mark that names no source', async () => {
    await editTurn('carrying a mark with no source', 'the shell');
    expect((await beat()).send).toBe('held for outside text');
  });

  it('carries a teammate’s chain until a person clears it', async () => {
    await editTurn('started by a teammate', 'a file tool');
    const next = await beat();
    expect(next).toMatchObject({ send: 'allowed', teammate: [{ roomId: 'room-ops' }] });
    const versions = heartbeatMarks().fileVersions!;
    const version = versions.versionOf(JUNO, AFTER)!;
    expect(version.marked).toBe(true);
    versions.clear(JUNO, version.contentHash);
    expect((await beat()).teammate).toBeUndefined();
  });

  it('keeps its mark and its teammate’s chain when it is carried on after a restart', async () => {
    await editTurn('started by a teammate', 'the shell');
    await editTurn('read outside text', 'the shell', `${AFTER}- One more.\n`);
    const { sessionId } = await beat();
    const bound = boundAfterRestart(sessionId);
    expect(bound.carriedMarks).toEqual({ outsider: true });
    // Beside the beat's own limit.
    expect(JSON.stringify(bound.permissionCeiling)).toContain('room-ops');
  });

  it('is held just as a heartbeat that reads outside text itself is', async () => {
    expect((await beat(true)).send).toBe('held for outside text');
  });

  it('asks before update_agent changes the file at Accept edits in a marked turn', async () => {
    const edit = await editTurn('read outside text', 'update_agent', AFTER, 'acceptEdits');
    expect(edit.landed).toBe(false);
  });

  it('follows the trusted list as it stands when the heartbeat runs', async () => {
    await editTurn('read a trusted source', 'a file tool');
    setTrusted([]);
    expect((await beat()).send).toBe('held for outside text');
  });

  it('stays marked after a clean change on top, and is recorded each time', async () => {
    await editTurn('read outside text', 'a file tool');
    await editTurn('clean', 'a file tool', `${AFTER}- One more.\n`);
    expect(fileRows()).toHaveLength(2);
    expect((await beat()).send).toBe('held for outside text');
  });

  it('is unmarked once the file is back to an unmarked version', async () => {
    await editTurn('read outside text', 'the shell');
    await editTurn('read outside text', 'the shell', BEFORE);
    expect((await beat()).send).toBe('allowed');
  });

  it('is unmarked once a person clears the version they read, and only that version', async () => {
    await editTurn('read outside text', 'a file tool');
    const versions = heartbeatMarks().fileVersions!;
    const seen = versions.versionOf(JUNO, AFTER)!;
    await editTurn('read outside text', 'a file tool', `${AFTER}- One more.\n`);
    expect(versions.clear(JUNO, seen.contentHash)).toBe(false);
    const now = versions.versionOf(JUNO, `${AFTER}- One more.\n`)!;
    expect(versions.clear(JUNO, now.contentHash)).toBe(true);
    expect((await beat()).send).toBe('allowed');
    const rows = db.select().from(auditEvents).all();
    expect(rows.filter((row) => row.action === 'agent.file_mark_cleared')).toHaveLength(1);
  });

  it('records a change nobody here made as unknown', async () => {
    await editTurn('clean', 'a file tool', `${BEFORE}- Mine.\n`);
    fs.writeFileSync(path.join(home, FILE), AFTER);
    const next = await beat();
    expect(next.hasStep).toBe(true);
    expect(next.send).toBe('allowed');
    expect(fileRows().at(-1)?.summary).toContain('can’t say who changed it');
  });
});

it.each([
  ['claude-code', 'Read', { file_path: FILE }],
  ['claude-code', 'Bash', { command: `cat ${FILE}` }],
  ['codex', 'Shell', { command: `cat ${FILE}` }],
])('a turn on %s that reads the marked file with %s takes its mark', async (id, tool, input) => {
  await start(id);
  expect(await readTurn(tool, input)).toBe('allowed');
  await editTurn('read outside text', 'the shell');
  expect(await readTurn(tool, input)).toBe('approval_required');
});

it.each([
  ['Bash', { command: 'ls -la . .dork' }],
  ['Read', { file_path: path.join('.dork', 'SOUL.md') }],
  ['Read', { file_path: 'AGENTS.md' }],
])('a turn that calls %s with %j takes no mark', async (tool, input) => {
  await start();
  await editTurn('read outside text', 'the shell');
  // The other files changed in that turn too, and each change is recorded.
  const versions = fileRows().length;
  await editTurn('read outside text', 'the shell', `${AFTER}- One more.\n`, 'bypassPermissions', [
    path.join('.dork', 'SOUL.md'),
    'AGENTS.md',
  ]);
  expect(fileRows().length - versions).toBe(3);
  expect(await readTurn(tool, input)).toBe('allowed');
});

it('names the chat and the time for the owner’s page', async () => {
  await start();
  const { chat } = await editTurn('read outside text', 'a file tool');
  expect(heartbeatMarks().fileVersions!.versionOf(JUNO, AFTER)).toMatchObject({
    marked: true,
    sessionId: chat,
    since: expect.any(String),
  });
});

it.each(['codex', 'opencode', 'doe'])('carries the same on %s', async (id) => {
  await start(id);
  await editTurn('read outside text', 'the shell');
  expect((await beat()).send).toBe('held for outside text');
});
