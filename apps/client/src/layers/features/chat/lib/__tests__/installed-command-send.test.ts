/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import { useSessionChatStore } from '@/layers/entities/session';
import { prepareInstalledCommandSend } from '../installed-command-send';

it('holds the selected revision and uploaded files until acceptance without clearing a newer pick', async () => {
  const id = 'installed-command-draft';
  const store = useSessionChatStore.getState();
  const text = '/greet Alice';
  const choice = { token: '/greet', reference: 'a'.repeat(64), cwd: '/workspace' };
  store.updateSession(id, { input: text, packageCommand: choice });
  store.updateSession(id, { input: text + ' Jones' });
  const clearFiles = vi.fn();
  const attempt = prepareInstalledCommandSend(id, text + ' Jones', async (content, files) => {
    files?.('Read greeting.txt', clearFiles);
    return content;
  })!;
  expect(await attempt.transform!(text + ' Jones')).toBe(text + ' Jones');
  expect(attempt.choice).toEqual({ kind: 'selected', reference: choice.reference });
  expect(attempt.context('Current turn')).toBe('Current turn\n\nRead greeting.txt');
  expect(clearFiles).not.toHaveBeenCalled();
  const replacement = { ...choice, reference: 'b'.repeat(64) };
  store.updateSession(id, { packageCommand: replacement });
  attempt.accepted(true);
  expect(clearFiles).toHaveBeenCalledTimes(1);
  expect(store.getSession(id)).toMatchObject({
    input: text + ' Jones',
    packageCommand: replacement,
  });
  store.updateSession(id, { input: '/another Alice' });
  expect(store.getSession(id).packageCommand).toBeUndefined();
});
