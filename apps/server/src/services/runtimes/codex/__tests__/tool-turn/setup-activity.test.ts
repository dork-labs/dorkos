import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { sessionPath } from '@dorkos/shared/session-link';
import { watchCodexSetup } from '../../../../../startup/runtimes/codex-setup.js';
import { ActivityService } from '../../../../record/activity/activity-service.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../../../core/capabilities/permission-enforcement.js';
import { setMarkedFullActivity } from '../../../../core/turn-power/full-autonomy.js';
import { recordTurnLevels } from '../../../../core/turn-power/turn-levels.js';
import { toolTurnFixture } from './fixture.js';

// On Linux the first Codex Full start in a process waits for its home's file scan.
vi.setConfig({ testTimeout: 30_000 });

it('stops during the setup snapshot without starting a transport turn', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const end = vi.fn(async () => {});
  const watch = vi.fn(async () => {
    await pending;
    return end;
  });
  const f = await toolTurnFixture(false, watch);
  const send = vi.spyOn(f.h.transport, 'runTurn');
  const revoke = vi.spyOn(f.service, 'revoke');
  f.runtime.ensureSession('s1', { cwd: f.desk, permissionMode: 'bypassPermissions' });
  const events: string[] = [];
  const run = (async () => {
    for await (const event of f.runtime.sendMessage('s1', 'hello', {
      cwd: f.desk,
      forAgent: f.home,
    }))
      events.push(event.type);
  })();
  try {
    await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
    await f.runtime.interruptQuery('s1');
    release();
    await run;
    expect(send.mock.calls.length).toBe(0);
    expect(events.filter((type) => type === 'done')).toHaveLength(1);
    expect(end).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'turn_cancelled');
  } finally {
    release();
    await run.catch(() => {});
    await f.close();
  }
});

it.each(['home', 'desk', 'lower ceiling', 'account overlap', 'interrupted'])(
  'records only observed setup changes in a completed Codex turn (%s)',
  async (scenario) => {
    const f = await toolTurnFixture(false, watchCodexSetup);
    const activity = new ActivityService(f.db);
    setMarkedFullActivity(activity);
    initPermissionGate({ readAgentPermissions: async () => ({ filesAndCommands: 'autonomy' }) });
    try {
      if (scenario === 'account overlap') vi.stubEnv('CODEX_HOME', path.join(f.home, '.codex'));
      const mode = 'bypassPermissions';
      f.runtime.ensureSession('s1', { cwd: f.desk, permissionMode: mode });
      let turns = 0;
      f.server.nextTurn(async (turn) => {
        turns++;
        const root = scenario === 'desk' ? f.desk : f.home;
        await mkdir(path.join(root, '.agents'), { recursive: true });
        await mkdir(path.join(root, '.codex'), { recursive: true });
        await writeFile(path.join(root, '.agents', 'guide.md'), 'Sample');
        await writeFile(path.join(root, '.codex', 'config.toml'), '# Sample');
        await writeFile(path.join(root, '.codex', 'notes.txt'), 'Other');
        turn.complete(scenario === 'interrupted' ? 'interrupted' : 'completed');
      });
      const sender = recordTurnLevels(f.runtime, () => mode);
      for await (const _ of sender.sendMessage('s1', 'hello', {
        cwd: f.desk,
        forAgent: f.home,
        ...(scenario === 'lower ceiling' ? { permissionCeiling: 'runtime-default' as const } : {}),
      })) {
        /* drain the actual app-server turn */
      }
      expect(turns).toBe(1);
      const { items } = await activity.list({ resourceId: 'files.own-folder', limit: 10 });
      if (scenario !== 'home') expect(items).toEqual([]);
      else {
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
          actorType: 'system',
          actorLabel: 'DorkOS',
          actorId: null,
          eventType: 'agent.setup_changed',
          summary: 'Detected setup file changes during this Codex turn.',
          linkPath: sessionPath({ session: 's1' }),
        });
        expect(items[0]?.metadata).toEqual({
          sessionId: 's1',
          seenAt: 'turn-end',
          changedCount: 2,
          changed: [path.join('.agents', 'guide.md'), path.join('.codex', 'config.toml')],
        });
      }
    } finally {
      setMarkedFullActivity(undefined);
      resetPermissionGate();
      vi.unstubAllEnvs();
      await f.close();
    }
  }
);
