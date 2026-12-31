import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { makeAppServerHarness } from '../../__tests__/app-server-harness.js';
import { setCodexAccountFolderActivity } from '../account-folder-notice.js';

it('warns once when the selected Codex home contains an account, even through an alias', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'codex-account-layout-'));
  const selected = path.join(root, 'codex');
  const sibling = path.join(root, 'codex-other');
  const account = path.join(sibling, 'example-account');
  const alias = path.join(root, 'alias');
  const cwd = path.join(root, 'project');
  const data = path.join(root, 'data');
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of [selected, account, cwd, data]) mkdirSync(folder, { recursive: true });
  symlinkSync(sibling, alias, 'junction');
  const emit = vi.fn();
  setCodexAccountFolderActivity(emit);
  onTestFinished(() => setCodexAccountFolderActivity(undefined));
  let codexHome = selected;
  const h = makeAppServerHarness({ personHome: () => codexHome });
  onTestFinished(() => h.pool.shutdown());
  async function turn(sessionId: string, accounts = [account]) {
    const request = h.request({ sessionId, cwd });
    const events = await h.run({
      ...request,
      tools: {
        ...request.tools,
        filePolicy: {
          roots: {
            cwd,
            home: root,
            data,
            accounts,
            agentHomes: [],
            agentFolders: [cwd],
          },
          writable: [],
        },
      },
    });
    expect(events.at(-1)?.type).toBe('done');
    expect(events.some((event) => event.type === 'error')).toBe(false);
  }
  await turn('ordinary');
  expect(emit).not.toHaveBeenCalled();
  codexHome = alias;
  await turn('nested');
  await turn('warm');
  expect(emit).toHaveBeenCalledTimes(1);
  expect(emit).toHaveBeenCalledWith('Keep Claude Code account folders outside the Codex home.');
  await turn('separated', [selected]);
  expect(emit).toHaveBeenCalledTimes(1);
  await turn('nested-again');
  expect(emit).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(emit.mock.calls)).not.toContain(root);
});
