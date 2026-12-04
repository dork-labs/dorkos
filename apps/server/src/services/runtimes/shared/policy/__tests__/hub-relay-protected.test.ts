/**
 * @vitest-environment node
 *
 * The hub's linked-computer folder, `hub-relay/`, is person-only, like `session-relay/`
 * (DOR-5585): it holds the computers this server links, each one's role, key, secret hash and
 * record id. These rows pin how each runtime answers a write under it, and that the server's own
 * link store still writes it.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPersonOnlyDataDeny } from '../../../claude-code/messaging/directory-grants.js';
import type { ShellChecker } from '../../../claude-code/shell-guard/guard-host.js';
import { checkShellCall } from '../../../claude-code/shell-guard/refusal-words.js';
import { createShellPathGuardHook } from '../../../claude-code/shell-guard/shell-path-guard.js';
import { launchShellRoots } from '../../../claude-code/shell-guard/shell-guard-launch.js';
import {
  codexPermissionProfile,
  codexProtectedConfig,
} from '../../../codex/policy/protected-profile.js';
import { isProtectedPath } from '../../../../core/protected-paths/protected-path-check.js';
import {
  readLinkedComputers,
  relaySecretHash,
  storeLinkedComputer,
} from '../../../../core/hub-relay/computer-store.js';
import { checkShellProtectedWrites } from '../shell-protected-writes.js';

let root: string;
let data: string;
let desk: string;
const roots = () => ({
  cwd: desk,
  data,
  home: path.join(root, 'home'),
  accounts: [path.join(root, 'account')],
  agentFolders: [desk],
  agentHomes: [path.join(data, 'agents', 'atlas')],
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-folder-')));
  data = path.join(root, 'dork');
  desk = path.join(root, 'desk');
  for (const folder of [path.join(data, 'hub-relay'), desk, ...roots().agentHomes]) {
    mkdirSync(folder, { recursive: true });
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const LEVELS = ['default', 'acceptEdits', 'bypassPermissions'] as const;

/** A Claude Code launch's options and a hook's input, by the functions' own types (the SDK stays in its folder). */
type LaunchOptions = Parameters<typeof applyPersonOnlyDataDeny>[0];
type HookInput = Parameters<ReturnType<typeof createShellPathGuardHook>>[0];

describe('hub-relay/ is person-only, like session-relay/', () => {
  it.each(LEVELS)('is refused to every file tool at the protected list, at %s', (mode) => {
    const file = path.join(data, 'hub-relay', 'computers.json');
    expect(isProtectedPath(file, 'write', { ...roots(), full: mode === 'bypassPermissions' })).toBe(
      true
    );
  });

  it.each(LEVELS)('is denied to Claude Code’s write tools at %s', (permissionMode) => {
    const launch: LaunchOptions = { permissionMode };
    applyPersonOnlyDataDeny(launch, data);
    const deny = (launch.settings as { permissions?: { deny?: string[] } }).permissions?.deny ?? [];
    for (const tool of ['Edit', 'Write', 'NotebookEdit']) {
      expect(deny).toContain(`${tool}(/${data}/hub-relay/**)`);
    }
  });

  /** The shell check in this process, as the guard's own process runs it. */
  const check: ShellChecker = async (command, shellRoots, reads) => ({
    outcome: 'checked',
    ...(await checkShellCall(command, shellRoots, reads)),
  });

  describe.each(['opencode', 'doe'] as const)('the shell guard, on %s', (runtime) => {
    it.each([
      ['a redirect onto the file', () => `echo '[]' > ${data}/hub-relay/computers.json`],
      ['a copy onto it', () => `cp /tmp/made-up ${data}/hub-relay/computers.json`],
      ['removing the folder', () => `rm -rf ${data}/hub-relay`],
      ['through the data folder variable', () => `echo x > $DORK_HOME/hub-relay/computers.json`],
    ])('refuses %s, at Full and below', async (_label, command) => {
      for (const full of [false, true]) {
        const verdict = await checkShellProtectedWrites({
          command: command(),
          roots: roots(),
          full,
          raisesCard: true,
          runtime,
          check: (line, shellRoots, reads) =>
            check(line, { ...shellRoots, env: { DORK_HOME: data } }, reads),
        });
        expect({ full, allowed: verdict.allowed }).toEqual({ full, allowed: false });
      }
    });

    it('lets a write to the agent’s own folder through at Full', async () => {
      const verdict = await checkShellProtectedWrites({
        command: `echo x > ${desk}/notes.md`,
        roots: roots(),
        full: true,
        raisesCard: true,
        runtime,
        check,
      });
      expect(verdict.allowed).toBe(true);
    });
  });

  // Claude Code's own shell hook, as a launch sets it up: its guard checks the whole protected
  // list now, as OpenCode's and Doe's do (DOR-5469, Security M9; DOR-3819). `session-relay/`,
  // the folder this one is modelled on, gets the same row.
  it.each(
    LEVELS.flatMap((mode) => [
      [mode, 'hub-relay/computers.json'] as const,
      [mode, 'session-relay/pin.json'] as const,
    ])
  )('is refused to Claude Code’s shell at %s, for %s', async (permissionMode, file) => {
    vi.stubEnv('DORK_HOME', data);
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'account'));
    const hook = createShellPathGuardHook({ permissionMode } as never, {
      check,
      roots: () =>
        launchShellRoots({ cwd: desk, accountRoot: path.join(root, 'account'), env: {} }),
      recordRefusal: () => {},
      log: { info: () => {}, warn: () => {} },
    });
    const input = {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: `echo x > ${data}/${file}` },
      tool_use_id: 'toolu_hub_relay',
      cwd: desk,
    } as unknown as HookInput;
    const answer = await hook(input, undefined, { signal: new AbortController().signal });
    expect(answer).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });

  it.each(LEVELS)('is read-only in Codex’s profile at %s', async (permissionMode) => {
    const config = await codexProtectedConfig(
      desk,
      { roots: roots(), writable: [] },
      { permissionMode }
    );
    const profiles = config.permissions as Record<string, { filesystem: Record<string, string> }>;
    const files = profiles[codexPermissionProfile({ permissionMode })]!.filesystem;
    expect(files[path.join(data, 'hub-relay')]).toBe('read');
  });

  it('is still written by the server’s own link store, on a hub with none linked yet', async () => {
    // A data folder with no hub-relay/ yet: the hub's first link.
    const fresh = path.join(root, 'fresh-dork');
    const { record } = await storeLinkedComputer(
      {
        computerId: 'made-up-computer',
        secretHash: relaySecretHash(randomBytes(32).toString('base64url')),
        computerKey: randomBytes(32).toString('base64url'),
        role: 'computer',
        linkedVia: 'https',
      },
      fresh
    );
    expect(readLinkedComputers(fresh)).toEqual([record]);
  });
});
