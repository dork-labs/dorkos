/**
 * Two space steps a boot composes (C23b part 4): shutdown ends every running turn last, whatever
 * stopped badly before it, and the git kill switch knows the folders config moved out of the data
 * directory as soon as the space's ports are handed in.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { configManager } from '../../../services/core/config-manager.js';
import { setAgentHomeRegistry } from '../../../services/core/agent-identity/agent-home.js';
import {
  mayRunGitHere,
  setGitGuardRoots,
} from '../../../services/core/agent-identity/may-run-git.js';
import type { ChatMessageService } from '../../../services/conversations/chat-messages/chat-message-service.js';
import { setChatMessageService } from '../../../services/conversations/chat-messages/chat-message-current.js';
import { installRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
import { openSettings } from '../infra.js';
import * as space from '../space.js';

describe('stopAgentMessages', () => {
  afterEach(() => {
    setChatMessageService(undefined);
    uninstallRunRecord();
  });

  it('ends a running turn as `shutdown`, last, even when an earlier stop throws', () => {
    const runs = installRunRecord(createTestDb(), { epoch: '01BOOTSTOPSAAAAAAAAAAAAAAA' });
    const run = runs.create({
      chatKey: crypto.randomUUID(),
      status: 'running',
      openedBy: 'caller',
      origin: null,
    });
    let whenChatsStopped: string | undefined;
    setChatMessageService({
      stop: () => {
        whenChatsStopped = runs.get(run.id)?.status;
        throw new Error('chats could not stop');
      },
    } as unknown as ChatMessageService);

    expect(() => space.stopAgentMessages()).toThrow('chats could not stop');

    expect(whenChatsStopped).toBe('running');
    expect(runs.get(run.id)).toMatchObject({ status: 'ended', ending: 'shutdown' });
  });
});

describe('wireSpacePorts', () => {
  let root: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'space-steps-')));
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
  });
  afterEach(() => {
    setGitGuardRoots(() => []);
    setAgentHomeRegistry(undefined);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps git out of an agents folder config moved outside the data directory', () => {
    const agentsDir = path.join(root, 'my-agents');
    const project = path.join(root, 'project');
    for (const dir of [agentsDir, project, path.join(root, 'dork')]) mkdirSync(dir);
    openSettings(path.join(root, 'dork'), { onBadSettings: 'throw' });
    setAgentHomeRegistry({
      isRegisteredHome: () => false,
      listRegisteredHomes: () => [],
      managedWorkspaceOwner: () => null,
      roomsDir: null,
      homesKnown: () => true,
    });
    configManager.set('agents', { ...configManager.get('agents'), defaultDirectory: agentsDir });
    // Nothing handed in yet: only the data directory is known.
    expect(mayRunGitHere(agentsDir)).toBe(true);

    space.wireSpacePorts(path.join(root, 'dork'));

    expect(mayRunGitHere(agentsDir)).toBe(false);
    expect(mayRunGitHere(project)).toBe(true);
  });
});
