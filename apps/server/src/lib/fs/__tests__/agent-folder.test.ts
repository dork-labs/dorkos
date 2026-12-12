/**
 * The folders that may not become an agent's home (DOR-4102): every agent's
 * instructions are read from them, so an agent made there plants text in all of
 * them. Real folders and real symlinks in a temp tree, since resolving links
 * is the half a mock can't answer.
 *
 * @module lib/fs/__tests__/agent-folder
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { initBoundary, BoundaryError } from '../../boundary.js';
import { configManager, initConfigManager } from '../../../services/core/config-manager.js';
import {
  isUnfitAgentFolder,
  isUnfitAgentFolderPath,
  UnfitAgentFolderError,
  UNFIT_AGENT_FOLDER_MESSAGE,
  validateAgentFolder,
} from '../agent-folder.js';

let tmpRoot: string;
/** The person's home folder, also the boundary. */
let HOME: string;
/** DorkOS's data folder inside it. */
let DATA: string;

beforeAll(async () => {
  // realpath'd: macOS temp dirs resolve from /var to /private/var.
  tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dor4102-')));
  HOME = path.join(tmpRoot, 'home');
  DATA = path.join(HOME, '.dork');
  await fs.mkdir(path.join(DATA, 'agents', 'scout'), { recursive: true });
  await fs.mkdir(path.join(DATA, 'workspaces'), { recursive: true });
  await fs.mkdir(path.join(HOME, 'projects', 'app'), { recursive: true });
  await fs.symlink(path.join(DATA, 'agents'), path.join(HOME, 'link-to-agents'));
  vi.stubEnv('HOME', HOME);
  vi.stubEnv('DORK_HOME', DATA);
  await initBoundary(HOME);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('validateAgentFolder', () => {
  it.each([
    ['the data folder', () => DATA],
    ['the bare agents folder', () => path.join(DATA, 'agents')],
    ['the bare workspaces folder', () => path.join(DATA, 'workspaces')],
    ['the home folder', () => HOME],
    ['the home folder as ~', () => '~'],
    ['a symlink to the agents folder', () => path.join(HOME, 'link-to-agents')],
    // Concatenated, not path.join: join would fold the `..` away before the guard sees it.
    ['the agents folder spelled with ..', () => `${DATA}/agents/scout/..`],
    ['the agents folder with a trailing slash', () => `${DATA}/agents/`],
    ['the home folder with a trailing slash', () => `${HOME}/`],
  ])('refuses %s with a sentence that says why', async (_label, folder) => {
    const refusal = await validateAgentFolder(folder()).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(UnfitAgentFolderError);
    expect((refusal as UnfitAgentFolderError).code).toBe('UNFIT_AGENT_FOLDER');
    expect((refusal as Error).message).toBe(UNFIT_AGENT_FOLDER_MESSAGE);
  });

  it.each([
    ['an agent folder inside agents', 'agents/scout', 'agents/scout'],
    ['a new agent folder inside agents', 'agents/fresh', 'agents/fresh'],
    ['a child reached through the symlink', '../link-to-agents/scout', 'agents/scout'],
    ['a project folder under home', '../projects/app', '../projects/app'],
    ['a sibling of the agents folder', 'agents-old', 'agents-old'],
  ])('allows %s', async (_label, asked, real) => {
    await expect(validateAgentFolder(path.join(DATA, asked))).resolves.toBe(path.join(DATA, real));
  });

  it('still refuses a folder outside the boundary as outside it, not as shared', async () => {
    const refusal = await validateAgentFolder(path.join(tmpRoot, 'elsewhere')).catch(
      (err: unknown) => err
    );
    expect(refusal).toBeInstanceOf(BoundaryError);
    expect(refusal).not.toBeInstanceOf(UnfitAgentFolderError);
  });

  it('says why for a shared folder the boundary would also refuse', async () => {
    await expect(validateAgentFolder(tmpRoot)).rejects.toBeInstanceOf(UnfitAgentFolderError);
  });

  it('refuses a folder the person set to hold every agent, by where it really is', async () => {
    // The configured folder is a symlink to `team-agents`; asking for the target is still refused.
    await fs.mkdir(path.join(HOME, 'team-agents', 'scout'), { recursive: true });
    await fs.symlink(path.join(HOME, 'team-agents'), path.join(HOME, 'agents-link'));

    for (const configured of [path.join(HOME, 'agents-link'), '~/team-agents']) {
      await expect(
        validateAgentFolder(path.join(HOME, 'team-agents'), [configured])
      ).rejects.toBeInstanceOf(UnfitAgentFolderError);
    }
    await expect(
      validateAgentFolder(path.join(HOME, 'team-agents', 'scout'), ['~/agents-link'])
    ).resolves.toBe(path.join(HOME, 'team-agents', 'scout'));
  });
});

describe('isUnfitAgentFolder', () => {
  it('counts every folder above the home folder, but not a sibling of it', async () => {
    expect(await isUnfitAgentFolder(tmpRoot)).toBe(true);
    expect(await isUnfitAgentFolder(path.parse(tmpRoot).root)).toBe(true);
    expect(await isUnfitAgentFolder(path.join(tmpRoot, 'home-other'))).toBe(false);
  });

  it('still allows a good folder when a configured one cannot be resolved', async () => {
    // Under a regular file: realpath fails with ENOTDIR, not ENOENT.
    await fs.writeFile(path.join(HOME, 'a-file'), '');
    const scout = path.join(DATA, 'agents', 'scout');
    expect(await isUnfitAgentFolder(scout, [path.join(HOME, 'a-file', 'agents')])).toBe(false);
  });
});

describe('on a disk that ignores case (macOS, Windows)', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
  });
  afterAll(() => {
    Object.defineProperty(process, 'platform', platform);
  });

  it('refuses a case variant of a shared folder, made yet or not', async () => {
    // Not made yet: realpath keeps the typed case, so only folding can match it.
    const missing = path.join(HOME, 'checkouts-to-be');
    expect(await isUnfitAgentFolder(path.join(HOME, 'Checkouts-To-Be'), [missing])).toBe(true);
    await expect(validateAgentFolder(`${DATA}/AGENTS`)).rejects.toBeInstanceOf(
      UnfitAgentFolderError
    );
    await expect(validateAgentFolder(`${DATA}/Workspaces/`)).rejects.toBeInstanceOf(
      UnfitAgentFolderError
    );
    expect(await isUnfitAgentFolder(HOME.toUpperCase())).toBe(true);
    // A child is still a child in any case.
    expect(await isUnfitAgentFolder(path.join(DATA, 'Agents', 'scout'))).toBe(false);
  });
});

describe('isUnfitAgentFolderPath', () => {
  it('answers for a folder as found, as discovery holds it', async () => {
    expect(await isUnfitAgentFolderPath(HOME)).toBe(true);
    expect(await isUnfitAgentFolderPath(DATA)).toBe(true);
    expect(await isUnfitAgentFolderPath(path.join(HOME, 'link-to-agents'))).toBe(true);
    expect(await isUnfitAgentFolderPath(path.join(HOME, 'projects', 'app'))).toBe(false);
  });
});

// Last: it loads a real config, which every later call would then read.
describe('the folders set in config', () => {
  it('refuses the configured workspaces folder by default, but not a checkout in it', async () => {
    const checkouts = path.join(HOME, 'checkouts');
    await fs.mkdir(path.join(checkouts, 'repo'), { recursive: true });
    initConfigManager(path.join(tmpRoot, 'config'));
    configManager.setDot('workspace.rootPath', checkouts);

    await expect(validateAgentFolder(checkouts)).rejects.toBeInstanceOf(UnfitAgentFolderError);
    await expect(validateAgentFolder(path.join(checkouts, 'repo'))).resolves.toBe(
      path.join(checkouts, 'repo')
    );
  });
});
