import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'crypto';
import { realpathSync } from 'fs';
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  getSessionInfo: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../../../lib/boundary.js', () => ({
  validateBoundary: vi.fn().mockResolvedValue(undefined),
  validateBoundaryOrDorkHome: vi.fn().mockResolvedValue(undefined),
}));

/** The one account folder whose filesystem refuses long names, like an encrypted Linux home. */
const refusing = vi.hoisted(() => ({ projects: '' }));

// The filesystem is the edge: no developer Mac can stage a filesystem with a
// 143-character name limit, so only the SDK's own probe of it is answered.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const lstatSync = ((target: string, ...rest: never[]) => {
    if (dirname(target) === refusing.projects && basename(target) === 'x'.repeat(144)) {
      throw Object.assign(new Error('name too long'), { code: 'ENAMETOOLONG' });
    }
    return (actual.lstatSync as (...args: unknown[]) => unknown)(target, ...rest);
  }) as typeof actual.lstatSync;
  return { ...actual, lstatSync };
});

import { TranscriptReader } from '../transcript-reader.js';

/**
 * On Linux, Claude Code 2.1.339 (SDK 0.3.339) files a long project path under a
 * name cut to 143 characters when the account folder refuses longer names. The
 * chats a person has there must still list, open and be found by id. Real
 * filesystem and real slug computation; only the SDK title lookup, the
 * boundary and the long-name probe are stubbed.
 */
describe('TranscriptReader on an account folder that refuses long names', () => {
  const ORIGINAL = {
    configDir: process.env.CLAUDE_CONFIG_DIR,
    home: process.env.HOME,
    userProfile: process.env.USERPROFILE,
  };
  const platform = process.platform;
  let tmp: string;
  let shortNames: string;
  let roomy: string;
  let vaultRoot: string;

  /** Write a one-message transcript under `account/projects/<folder>/`. */
  async function seed(account: string, folder: string, sessionId: string): Promise<void> {
    const dir = join(account, 'projects', folder);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, `${sessionId}.jsonl`),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'hello' },
        timestamp: '2026-07-01T00:00:00.000Z',
        cwd: vaultRoot,
      }) + '\n'
    );
  }

  beforeEach(async () => {
    tmp = realpathSync(await mkdtemp(join(tmpdir(), 'claude-short-')));
    process.env.HOME = tmp;
    process.env.USERPROFILE = tmp;
    shortNames = join(tmp, 'claude-active');
    roomy = join(tmp, '.claude');
    await mkdir(join(shortNames, 'projects'), { recursive: true });
    await mkdir(join(roomy, 'projects'), { recursive: true });
    refusing.projects = join(shortNames, 'projects');
    process.env.CLAUDE_CONFIG_DIR = shortNames;
    // A slug of 170 characters: past the 143 cut, short of the 200 one.
    vaultRoot = join(tmp, 'p'.repeat(170 - tmp.length - 1));
    await mkdir(vaultRoot, { recursive: true });
    Object.defineProperty(process, 'platform', { value: 'linux' });
  });

  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: platform });
    for (const [key, value] of [
      ['CLAUDE_CONFIG_DIR', ORIGINAL.configDir],
      ['HOME', ORIGINAL.home],
      ['USERPROFILE', ORIGINAL.userProfile],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(tmp, { recursive: true, force: true });
  });

  it('lists, opens and finds by id a chat filed under the 143-character name', async () => {
    const full = vaultRoot.replace(/[^a-zA-Z0-9]/g, '-');
    expect(full.length).toBeGreaterThan(143);
    expect(full.length).toBeLessThanOrEqual(200);
    // Worked out from the SDK's rule, not by the module under test.
    const sha = createHash('sha256').update(vaultRoot).digest('hex').slice(0, 16);
    const cut = `${full.slice(0, 126)}-${sha}`;
    const cutId = 'dddddddd-0000-4000-8000-000000000001';
    const fullId = 'dddddddd-0000-4000-8000-000000000002';
    await seed(shortNames, cut, cutId);
    // The other account takes long names, so the same folder keeps its full name there.
    await seed(roomy, full, fullId);

    const reader = new TranscriptReader();
    expect((await reader.listSessions(vaultRoot)).map((s) => s.id).sort()).toEqual([cutId, fullId]);
    await expect(reader.hasTranscript(vaultRoot, cutId)).resolves.toEqual({
      exists: true,
      root: shortNames,
    });
    expect((await reader.listTranscripts(vaultRoot)).sort()).toEqual([cutId, fullId]);
    expect(reader.getTranscriptsDir(vaultRoot)).toBe(join(shortNames, 'projects', cut));
    await expect(reader.findSession(cutId, { cwdHint: vaultRoot })).resolves.toMatchObject({
      id: cutId,
      cwd: vaultRoot,
    });
  });
});
