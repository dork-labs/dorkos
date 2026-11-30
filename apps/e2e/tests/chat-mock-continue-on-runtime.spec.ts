import { expect } from '@playwright/test';
import { test } from '../fixtures/base';
import { ChatPage } from '../pages/ChatPage.js';
import { MOCK_API_URL, useMockServer } from './chat/mock-server.js';

/**
 * A started chat continues on another runtime (ADR 261130-135004, DOR-5552):
 * pick the runtime in the composer's status line, confirm, land in a new chat
 * there, and send its first message. The test server registers two test-mode
 * runtimes ('test-mode' and 'test-mode-b'), so the pick is real.
 */
const agentDir = useMockServer();

test.describe('Continue a chat on another runtime', () => {
  test('pick → confirm → new chat → first message, with both chats linked', async ({
    page,
    request,
  }) => {
    const chat = new ChatPage(page);
    // Started on the second runtime: the status line shows the runtime chip for
    // a chat that is not on the default one (a pin shows it for any chat).
    await chat.goto(undefined, { dir: agentDir(), runtime: 'test-mode-b' });
    await chat.sendMessage('Plan the launch checklist');
    const feed = page.getByTestId('transcript-feed');
    await expect(feed.getByText('Echo: Plan the launch checklist')).toBeVisible({
      timeout: 10_000,
    });
    const oldId = await chat.getSessionId();
    expect(oldId).toBeTruthy();

    // The started chat's runtime chip is a menu now, not a read-only mark.
    await page.getByTestId('runtime-move-trigger').click();
    await page.getByRole('menuitem', { name: /Test Mode/ }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(
      'Starts a new chat on Test Mode. It gets a summary of this one, not its full history.'
    );
    await dialog.getByRole('button', { name: 'Start new chat' }).click();

    // A new chat opens, says where it came from, and nothing has run in it.
    await expect.poll(() => chat.getSessionId(), { timeout: 10_000 }).not.toBe(oldId);
    const newId = await chat.getSessionId();
    await expect(page.getByTestId('continued-from-line')).toContainText(
      'Continued from test-mode-b'
    );
    await expect(feed.getByText('Echo: Plan the launch checklist')).toHaveCount(0);

    // The first message binds it to the runtime picked.
    await chat.sendMessage('Now write the release note');
    await expect(feed.getByText('Echo: Now write the release note')).toBeVisible({
      timeout: 10_000,
    });
    const bound = await request.get(`${MOCK_API_URL}/api/sessions/${newId}/runtime-type`);
    expect(await bound.json()).toEqual({ runtime: 'test-mode' });

    // The old chat still opens, and says where it went.
    await page.getByTestId('continued-from-line').getByRole('button').click();
    await expect.poll(() => chat.getSessionId(), { timeout: 10_000 }).toBe(oldId);
    await expect(page.getByTestId('continued-on-line')).toContainText('Continued on Test Mode');
  });
});
