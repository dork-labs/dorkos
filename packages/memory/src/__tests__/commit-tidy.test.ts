import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { MemoryCapExceededError } from '@dorkos/shared/memory-provider';
import { MemoryTidyConflictError } from '@dorkos/shared/memory-tidy';

import { MEMORY_MAX_CHARS } from '../constants.js';
import { parseFrontmatter } from '../notes.js';
import { commitTidy, noteFileChars, type TidyCommit } from '../store.js';

let root: string;
let agentPath: string;

const MEMORY =
  '## Notes\n- one fact (noted in #ops, 2026-10-01)\n- long steps (noted in #ops, 2026-10-02)\n';
const TIDIED =
  '## Notes\n- one fact (noted in #ops, 2026-10-01)\n- three fact (noted in a direct chat, 2026-10-03)\n';
const INBOX =
  '---\nname: inbox\ndescription: "waiting"\n---\n- three fact (noted in a direct chat, 2026-10-03)\n';
const MOVED = '- long steps (noted in #ops, 2026-10-02)';

/** The path of a file under the staged agent's `.dork/`. */
function at(rel: string): string {
  return path.join(agentPath, '.dork', rel);
}

/** Write a file under the staged agent's `.dork/`. */
async function seed(rel: string, content: string): Promise<void> {
  await mkdir(path.dirname(at(rel)), { recursive: true });
  await writeFile(at(rel), content, 'utf8');
}

/** Read a file under the staged agent's `.dork/`, or `null`. */
async function read(rel: string): Promise<string | null> {
  return readFile(at(rel), 'utf8').catch(() => null);
}

/** A commit that writes TIDIED, moves one line out and empties the inbox. */
function commit(overrides: Partial<TidyCommit> = {}): TidyCommit {
  return {
    expectedMemory: MEMORY,
    expectedInbox: INBOX,
    memory: TIDIED,
    moves: new Map([['release-steps', { description: 'How a release goes', lines: [MOVED] }]]),
    ...overrides,
  };
}

const ref = (): { agentId: string; agentPath: string } => ({ agentId: 'alpha', agentPath });

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-memory-commit-'));
  agentPath = path.join(root, 'agents', 'alpha');
  await seed('MEMORY.md', MEMORY);
  await seed('memory/inbox.md', INBOX);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('commitTidy', () => {
  it('writes the memory, creates the moved-to notes file, and removes the inbox', async () => {
    const writes = await commitTidy(ref(), commit());

    expect(await read('MEMORY.md')).toBe(TIDIED);
    const note = (await read('memory/release-steps.md'))!;
    expect(parseFrontmatter(note)).toMatchObject({
      description: 'How a release goes',
      body: `${MOVED}\n`,
    });
    expect(await read('memory/inbox.md')).toBeNull();
    expect(writes).toEqual(
      new Map<string, string | null>([
        ['memory/release-steps.md', note],
        ['MEMORY.md', TIDIED],
        ['memory/inbox.md', null],
      ])
    );
  });

  it('appends to a notes file that already exists, keeping what was there', async () => {
    const existing =
      '---\nname: release-steps\ndescription: "Old"\n---\n- step zero (noted in #ops, 2026-09-01)\n';
    await seed('memory/release-steps.md', existing);

    await commitTidy(ref(), commit());

    expect(await read('memory/release-steps.md')).toBe(`${existing}${MOVED}\n`);
  });

  it('writes nothing when MEMORY.md changed after the tidy read it', async () => {
    const changed = `${MEMORY}- saved mid-tidy (noted in a direct chat, 2026-10-04)\n`;
    await seed('MEMORY.md', changed);

    const err = await commitTidy(ref(), commit()).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(MemoryTidyConflictError);
    expect((err as MemoryTidyConflictError).file).toBe('memory');
    expect(await read('MEMORY.md')).toBe(changed);
    expect(await read('memory/inbox.md')).toBe(INBOX);
    expect(await read('memory/release-steps.md')).toBeNull();
  });

  it('writes nothing when a note landed in the inbox after the tidy read it', async () => {
    const err = await commitTidy(ref(), commit({ expectedInbox: null })).catch((e: unknown) => e);

    expect((err as MemoryTidyConflictError).file).toBe('inbox');
    expect(await read('MEMORY.md')).toBe(MEMORY);
    expect(await read('memory/inbox.md')).toBe(INBOX);
  });

  it('reports a notes file’s size, and 0 for one that does not exist', async () => {
    expect(await noteFileChars(agentPath, 'inbox')).toBe(INBOX.length);
    expect(await noteFileChars(agentPath, 'release-steps')).toBe(0);
    await expect(noteFileChars(agentPath, '../MEMORY')).rejects.toThrow();
  });

  it(`refuses a memory over ${MEMORY_MAX_CHARS} characters and writes nothing`, async () => {
    const big = `## Notes\n- ${'x'.repeat(MEMORY_MAX_CHARS)}\n`;

    await expect(commitTidy(ref(), commit({ memory: big }))).rejects.toBeInstanceOf(
      MemoryCapExceededError
    );
    expect(await read('MEMORY.md')).toBe(MEMORY);
    expect(await read('memory/inbox.md')).toBe(INBOX);
    expect(await read('memory/release-steps.md')).toBeNull();
  });
});
