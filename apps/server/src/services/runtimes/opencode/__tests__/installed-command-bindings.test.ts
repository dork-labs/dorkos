/** @vitest-environment node */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OpenCodeInstalledCommandBindings } from '../messaging/installed-command-bindings.js';

it('releasing an earlier command removes only its own prepared context', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oc-bindings-'));
  const commands = new OpenCodeInstalledCommandBindings(() => root);
  try {
    const first = await commands.bindMessage(root, 'ses_one', { system: 'First', parts: [] });
    const second = await commands.bindMessage(root, 'ses_one', {
      system: 'Second',
      parts: [
        { type: 'text', text: 'For the second turn', synthetic: true },
        { type: 'text', text: '/hello Morgan' },
      ],
    });
    expect(first.messageID).toMatch(/^msg_[0-9a-f]{26}$/u);
    expect(second.messageID).not.toBe(first.messageID);
    expect(await readdir(root)).toHaveLength(2);
    await first.release();
    await first.release();
    const files = await readdir(root);
    expect(files).toHaveLength(1);
    expect(JSON.parse(await readFile(join(root, files[0]!), 'utf8'))).toEqual({
      system: 'Second',
      parts: [{ text: 'For the second turn', id: expect.stringMatching(/^prt_[0-9a-f]{26}$/u) }],
    });
    await second.release();
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
