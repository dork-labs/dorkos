/**
 * Which folder a chat may start in, asked of real folders and links in a
 * made-up home: the folder is judged by where it leads, and a key below Full
 * autonomy also needs one that holds nothing that runs on its own.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setProtectedAccountRoots } from '../../../core/protected-paths/protected-path-roots.js';
import { sessionAgentFacts, setSessionAgentFacts } from '../../turn-port/agent-facts.js';
import {
  KEY_NEEDS_FULL_FOLDER_MESSAGE,
  launchPlaceRefusal,
  PROTECTED_FOLDER_MESSAGE,
  type SessionLauncher,
} from '../launch-caller.js';

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-folder-')));
const PROJECT = path.join(HOME, 'code', 'project');
const AGENT = path.join(HOME, 'code', 'agent');

const KEY: SessionLauncher = { kind: 'program', keyId: 'key-act' };
const FULL_KEY: SessionLauncher = { kind: 'program', keyId: 'key-full' };
const PERSON: SessionLauncher = { kind: 'person' };
const AN_AGENT: SessionLauncher = { kind: 'agent', agentPath: AGENT };

/** The sentence this caller gets for a new chat in `cwd`, or `null` when it may start one. */
const answer = (launcher: SessionLauncher, cwd: string) =>
  launchPlaceRefusal(undefined, launcher, { cwd })?.message ?? null;

beforeAll(() => {
  vi.stubEnv('HOME', HOME);
  vi.stubEnv('DORK_HOME', path.join(HOME, '.dork'));
  vi.stubEnv('XDG_CONFIG_HOME', '');
  setProtectedAccountRoots(() => [path.join(HOME, '.claude')]);
  // No folder here is another agent's; that rule has its own tests.
  setSessionAgentFacts({
    ...sessionAgentFacts(),
    home: () => ({ kind: 'none' }),
    keyHasFullAutonomy: (keyId) => keyId === 'key-full',
  });
  for (const dir of ['code/project/inside', 'code/agent', 'store', '.ssh', '.dork/relay']) {
    fs.mkdirSync(path.join(HOME, dir), { recursive: true });
  }
  fs.mkdirSync(path.join(HOME, 'Library', 'LaunchAgents', 'inside'), { recursive: true });
  const link = (name: string, to: string) => fs.symlinkSync(to, path.join(PROJECT, name));
  // One folder below home, where the project is two: `..` after it is home.
  link('pkg', path.join(HOME, 'store'));
  link('to-home', HOME);
  link('to-ssh', path.join(HOME, '.ssh'));
  link('to-data', path.join(HOME, '.dork', 'relay'));
  link('to-nothing', path.join(HOME, '.dork', 'not-yet'));
  link('to-login-items', path.join(HOME, 'Library', 'LaunchAgents'));
});

afterAll(() => {
  setSessionAgentFacts(undefined);
  vi.unstubAllEnvs();
  fs.rmSync(HOME, { recursive: true, force: true });
});

describe('the folder a chat starts in', () => {
  it.each([
    ['home', HOME],
    ['SSH’s folder', `${HOME}/.ssh`],
    ['the data folder', `${HOME}/.dork/relay`],
    ['a name in the data folder that starts with dots', `${HOME}/.dork/..notes`],
    ['a link to home', `${PROJECT}/to-home`],
    ['a link to SSH’s folder', `${PROJECT}/to-ssh`],
    ['a link to the data folder', `${PROJECT}/to-data`],
    ['home, above a link', `${PROJECT}/pkg/..`],
    ['SSH’s folder, beside a link', `${PROJECT}/pkg/../.ssh`],
    ['the data folder, beside a link', `${PROJECT}/pkg/../.dork/relay`],
    ['home, as a tilde', '~'],
    ['SSH’s folder, under a tilde', '~/.ssh'],
    ['a new folder behind a link', `${PROJECT}/to-data/new`],
    ['a link to a folder that isn’t there yet', `${PROJECT}/to-nothing`],
  ])('is judged by where it leads: %s', (_name, cwd) => {
    for (const launcher of [KEY, FULL_KEY, AN_AGENT]) {
      expect(answer(launcher, cwd), launcher.kind).toBe(PROTECTED_FOLDER_MESSAGE);
    }
    expect(answer(PERSON, cwd)).toBeNull();
  });

  it.each([
    ['login items', '/Library/LaunchAgents'],
    ['a folder inside them', '/Library/LaunchAgents/inside'],
    ['the folder that holds them', '/Library'],
    ['a link to them', '/code/project/to-login-items'],
    ['them, beside a link', '/code/project/pkg/../Library/LaunchAgents'],
    ['git’s settings, not there yet', '/.config/git'],
    ['the settings folder, in other letters', '/.CONFIG'],
  ])('needs a key at Full autonomy when files in it run on their own: %s', (_name, folder) => {
    const cwd = `${HOME}${folder}`;
    expect(answer(KEY, cwd)).toBe(KEY_NEEDS_FULL_FOLDER_MESSAGE);
    for (const launcher of [FULL_KEY, PERSON, AN_AGENT]) {
      expect(answer(launcher, cwd), launcher.kind).toBeNull();
    }
  });

  it('is asked of a chat no agent runs too', () => {
    const cwd = path.join(HOME, 'Library');
    expect(launchPlaceRefusal(undefined, KEY, { cwd, chatAgent: null })?.message).toBe(
      KEY_NEEDS_FULL_FOLDER_MESSAGE
    );
  });

  it('is asked where the turn stands in a chat an agent runs, for a key', () => {
    const cwd = path.join(HOME, 'Library');
    const places = [{ cwd, chatAgent: AGENT }, { chatAgent: cwd }, { agentPath: cwd }];
    for (const place of places) {
      const code = (launcher: SessionLauncher) =>
        launchPlaceRefusal(undefined, launcher, place)?.message ?? null;
      expect(code(KEY)).toBe(KEY_NEEDS_FULL_FOLDER_MESSAGE);
      expect(code(FULL_KEY)).toBeNull();
      expect(code(PERSON)).toBeNull();
    }
    expect(launchPlaceRefusal(undefined, KEY, { cwd: AGENT, chatAgent: AGENT })).toBeNull();
    // An agent's own chat there stays its own.
    const own: SessionLauncher = { kind: 'agent', agentPath: cwd };
    expect(launchPlaceRefusal(undefined, own, { cwd, chatAgent: cwd })).toBeNull();
  });

  it('may be an ordinary folder, for every caller', () => {
    for (const cwd of [PROJECT, `${PROJECT}/pkg`, `${PROJECT}/new`, `${PROJECT}/pkg/../code`]) {
      for (const launcher of [KEY, FULL_KEY, AN_AGENT, PERSON]) {
        expect(answer(launcher, cwd), `${launcher.kind} ${cwd}`).toBeNull();
      }
    }
    expect(answer(AN_AGENT, AGENT)).toBeNull();
  });
});
