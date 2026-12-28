/**
 * An agent's nickname is written once, by this computer, and never moves
 * (DOR-3065). Real files and a real database; only the name maker is a stand-in.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { agents, eq, type Db } from '@dorkos/db';
import type { NicknameNamer } from '../agent-nicknames.js';
import { writeManifest } from '../manifest.js';
import { MeshCore } from '../mesh-core.js';
import { cleanTempDirsAfterEach, makeManifest, makeTempDir } from './mesh-core.fixtures.js';

const OLDER = '01JKABC0000100000000000000';
const NEWER = '01JKABC0000200000000000000';

/** Every agent draws the same name, so every test is also a clash. */
function namer(base = 'Same Name'): NicknameNamer {
  return {
    baseFor: () => base,
    withSuffix: (name, n) => (n === 1 ? name : `${name} ${'I'.repeat(n)}`),
    normalize: (name) => name.toLowerCase().replace(/[^a-z ]/g, ''),
    maxSuffix: 3,
  };
}

let db: Db;
let base: string;

beforeEach(async () => {
  db = createTestDb();
  base = await makeTempDir();
});

cleanTempDirsAfterEach();

function mesh(options: { enabled?: boolean; namer?: NicknameNamer } = {}): MeshCore {
  return new MeshCore({
    db,
    defaultScanRoot: base,
    nicknames: { namer: options.namer ?? namer(), enabled: () => options.enabled ?? true },
  });
}

const fileOf = (folder: string) => path.join(base, folder, '.dork', 'agent.json');
const textOf = (folder: string) => fs.readFile(fileOf(folder), 'utf-8');
const storedIn = async (folder: string) => JSON.parse(await textOf(folder)).nickname as unknown;

/** An agent from before nicknames: its file and its row, neither holding one. */
async function olderAgent(
  core: MeshCore,
  folder: string,
  id: string,
  registeredAt: string,
  nickname?: string
) {
  await fs.mkdir(path.join(base, folder), { recursive: true });
  await writeManifest(
    path.join(base, folder),
    makeManifest({ id, name: folder, registeredAt, ...(nickname ? { nickname } : {}) })
  );
  await core.syncFromDisk(path.join(base, folder));
}

describe('a clash', () => {
  it('is settled in creation order, and never moves or reuses a stored name', async () => {
    const core = mesh();
    await olderAgent(core, 'third', '01JKABC0000300000000000000', '2026-03-03T00:00:00.000Z');
    await olderAgent(core, 'first', OLDER, '2026-01-01T00:00:00.000Z');
    await olderAgent(core, 'second', NEWER, '2026-02-02T00:00:00.000Z', 'same name');
    await olderAgent(core, 'fourth', '01JKABC0000400000000000000', '2026-04-04T00:00:00.000Z');
    await core.ensureNicknames();
    expect(await storedIn('second')).toBe('same name');
    expect(await storedIn('first')).toBe('Same Name II');
    expect(await storedIn('third')).toBe('Same Name III');
    // The fourth finds all three forms taken and gets none, rather than a copy.
    expect(await storedIn('fourth')).toBeUndefined();
  });
});

describe('a new agent', () => {
  it('is born with a nickname, with faces off too', async () => {
    const core = mesh({ enabled: false });
    await fs.mkdir(path.join(base, 'fresh'), { recursive: true });
    const agent = await core.registerByPath(path.join(base, 'fresh'), {
      name: 'fresh',
      runtime: 'claude-code',
    });
    expect(await storedIn('fresh')).toBe('Same Name');
    expect(core.get(agent.id)?.nickname).toBe('Same Name');
  });

  it('never takes the name an older agent is about to get', async () => {
    const core = mesh();
    await olderAgent(core, 'older', OLDER, '2026-01-01T00:00:00.000Z');
    await fs.mkdir(path.join(base, 'fresh'), { recursive: true });
    await Promise.all([
      core.registerByPath(path.join(base, 'fresh'), { name: 'fresh', runtime: 'claude-code' }),
      core.ensureNicknames(),
    ]);
    expect(await storedIn('older')).toBe('Same Name');
    expect(await storedIn('fresh')).toBe('Same Name II');
  });
});

describe('an agent from before nicknames', () => {
  it('keeps its file byte for byte while faces are off', async () => {
    const core = mesh({ enabled: false });
    await olderAgent(core, 'older', OLDER, '2026-01-01T00:00:00.000Z');
    const before = await textOf('older');
    await core.ensureNicknames();
    expect(await textOf('older')).toBe(before);
    expect(core.get(OLDER)?.nickname).toBeUndefined();
  });

  it('gets one name when many readers ask at once', async () => {
    const core = mesh();
    await olderAgent(core, 'newer', NEWER, '2026-02-02T00:00:00.000Z');
    await olderAgent(core, 'older', OLDER, '2026-01-01T00:00:00.000Z');
    await Promise.all(Array.from({ length: 8 }, () => core.ensureNicknames()));
    expect(await storedIn('older')).toBe('Same Name');
    expect(await storedIn('newer')).toBe('Same Name II');
    expect(core.listWithPaths().map((agent) => agent.nickname)).toHaveLength(2);
    expect(core.get(NEWER)?.nickname).toBe('Same Name II');
  });

  it('keeps its name on a second read, a restart, and when the name lists change', async () => {
    const first = mesh();
    await olderAgent(first, 'older', OLDER, '2026-01-01T00:00:00.000Z');
    await first.ensureNicknames();
    const written = await textOf('older');

    const later = mesh({ namer: namer('Different Name') });
    await later.reconcileOnStartup();
    await later.ensureNicknames();
    await later.ensureNicknames();
    expect(await textOf('older')).toBe(written);
    expect(later.get(OLDER)?.nickname).toBe('Same Name');
  });

  it('keeps the name its file already holds when the row has none', async () => {
    const core = mesh();
    await olderAgent(core, 'older', OLDER, '2026-01-01T00:00:00.000Z');
    const raw = JSON.parse(await textOf('older')) as Record<string, unknown>;
    await fs.writeFile(fileOf('older'), JSON.stringify({ ...raw, nickname: 'From The File' }));
    await core.ensureNicknames();
    expect(await storedIn('older')).toBe('From The File');
    expect(core.get(OLDER)?.nickname).toBe('From The File');
  });

  it('replaces a name in its file that the manifest would not accept', async () => {
    const core = mesh();
    await olderAgent(core, 'older', OLDER, '2026-01-01T00:00:00.000Z');
    const raw = JSON.parse(await textOf('older')) as Record<string, unknown>;
    await fs.writeFile(fileOf('older'), JSON.stringify({ ...raw, nickname: 'x'.repeat(101) }));
    await core.ensureNicknames();
    expect(await storedIn('older')).toBe('Same Name');
    expect(core.get(OLDER)?.nickname).toBe('Same Name');
  });
});

describe('a stored nickname', () => {
  it('survives an update, and one that tries to change it', async () => {
    const core = mesh();
    await olderAgent(core, 'older', OLDER, '2026-01-01T00:00:00.000Z');
    await core.ensureNicknames();
    await core.update(OLDER, { description: 'busy', nickname: 'Hijacked' } as never);
    expect(await storedIn('older')).toBe('Same Name');
    expect(core.get(OLDER)).toMatchObject({ description: 'busy', nickname: 'Same Name' });
  });

  it('goes back into a file that lost it', async () => {
    const core = mesh();
    await olderAgent(core, 'older', OLDER, '2026-01-01T00:00:00.000Z');
    await core.ensureNicknames();
    const { nickname: _lost, ...rest } = JSON.parse(await textOf('older')) as Record<
      string,
      unknown
    >;
    await fs.writeFile(fileOf('older'), JSON.stringify(rest));
    await core.reconcileOnStartup();
    expect(await storedIn('older')).toBe('Same Name');
    expect(core.get(OLDER)?.nickname).toBe('Same Name');
  });
});

describe('one Block Buddy per agent', () => {
  const early = '2026-01-01T00:00:00.000Z';
  const late = '2026-02-02T00:00:00.000Z';
  const rename = async (folder: string, nickname: string) => {
    const raw = JSON.parse(await textOf(folder)) as Record<string, unknown>;
    await fs.writeFile(fileOf(folder), JSON.stringify({ ...raw, nickname }));
  };

  it.each([
    [OLDER, NEWER],
    [NEWER, OLDER],
  ])('keeps one Block Buddy per agent, in either order (%s first)', async (first, second) => {
    const core = mesh();
    await olderAgent(core, 'first', first, first === OLDER ? early : late, 'Calm Otter');
    await olderAgent(core, 'second', second, second === OLDER ? early : late, 'CALM OTTER');
    expect(core.get(first)?.nickname).toBe('Calm Otter');
    expect(core.get(second)?.nickname).toBeUndefined();
    await core.ensureNicknames();
    await core.reconcileOnStartup();
    expect(core.get(first)?.nickname).toBe('Calm Otter');
    expect(core.get(second)?.nickname).toBe('Same Name');
    expect(await storedIn('second')).toBe('Same Name');
  });

  it("keeps an agent's nickname when its file changes", async () => {
    const core = mesh();
    await olderAgent(core, 'older', OLDER, early, 'Calm Otter');
    await olderAgent(core, 'newer', NEWER, late, 'Bold Heron');
    await rename('newer', 'Calm Otter');
    await core.syncFromDisk(path.join(base, 'newer'));
    expect(core.get(NEWER)?.nickname).toBe('Bold Heron');
    await core.reconcileOnStartup();
    expect(core.get(OLDER)?.nickname).toBe('Calm Otter');
    expect(core.get(NEWER)?.nickname).toBe('Bold Heron');
    expect(await storedIn('newer')).toBe('Bold Heron');
  });

  it('gives an adopted agent its own nickname', async () => {
    const core = mesh();
    await olderAgent(core, 'older', OLDER, early, 'Calm Otter');
    const folder = path.join(base, 'adopted');
    await fs.mkdir(folder, { recursive: true });
    await writeManifest(
      folder,
      makeManifest({ id: NEWER, name: 'adopted', nickname: 'Calm Otter' })
    );
    const adopted = await core.registerByPath(folder, {});
    expect(adopted).toMatchObject({ id: NEWER, name: 'adopted' });
    expect(adopted.nickname).toBeUndefined();
    const scan = core.discover([base]);
    for await (const event of scan)
      if (event.type === 'auto-import' && event.data.manifest.id === NEWER)
        expect(event.data.manifest.nickname).toBeUndefined();
    await core.update(NEWER, { description: 'changed' });
    expect(await storedIn('adopted')).toBeUndefined();
    await core.ensureNicknames();
    expect(core.get(NEWER)?.nickname).toBe('Same Name');
  });

  it.each([
    // Neither id makes the name, so the earlier one keeps it.
    { shared: 'Calm Otter', makes: 'Bold Heron', keeps: OLDER, loses: NEWER },
    // The newer agent's id makes it, so it keeps it.
    { shared: 'Bold Heron', makes: 'Bold Heron', keeps: NEWER, loses: OLDER },
  ])('settles stored nicknames once at startup ($shared)', async (stored) => {
    const names = {
      ...namer(),
      baseFor: (id: string) => (id === NEWER ? stored.makes : 'Same Name'),
    };
    const before = mesh({ namer: names });
    await olderAgent(before, 'older', OLDER, early, 'First Name');
    await olderAgent(before, 'newer', NEWER, late, stored.shared);
    db.update(agents).set({ nickname: stored.shared }).where(eq(agents.id, OLDER)).run();
    const core = mesh({ namer: names });
    expect(core.get(stored.keeps)?.nickname).toBe(stored.shared);
    expect(core.get(stored.loses)?.nickname).toBeUndefined();
  });

  it('changes nothing on a second reconcile, with faces off', async () => {
    const core = mesh({ enabled: false });
    await olderAgent(core, 'older', OLDER, early, 'Calm Otter');
    await olderAgent(core, 'newer', NEWER, late, 'Calm Otter');
    await core.reconcileOnStartup();
    const settled = [db.select().from(agents).all(), await textOf('newer')];
    const changes: unknown[] = [];
    core.onAgentsChanged((change) => changes.push(change));
    await core.reconcileOnStartup();
    expect([db.select().from(agents).all(), await textOf('newer')]).toEqual(settled);
    expect(changes).toEqual([]);
  });

  it('lets two nicknames with nothing to draw stand', async () => {
    const core = mesh();
    await olderAgent(core, 'older', OLDER, early, '!!!');
    await olderAgent(core, 'newer', NEWER, late, '???');
    expect(core.get(OLDER)?.nickname).toBe('!!!');
    expect(core.get(NEWER)?.nickname).toBe('???');
  });
});
