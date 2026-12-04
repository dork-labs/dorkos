import { randomUUID } from 'node:crypto';
import { expect, test } from '../fixtures';
import { ChatPage } from '../pages/ChatPage';
import { HELPER_LABEL, PARENT_REPLY, PROVIDER_URL } from './lane';

test('keeps one native Codex helper in its parent chat through reload [DOR-2519]', async ({
  page,
  request,
}) => {
  const status = async () => {
    const response = await request.get(`${PROVIDER_URL}/fixture/status`);
    expect(response.ok()).toBe(true);
    const value = (await response.json()) as { project: string; failure: string | null };
    expect(value.failure).toBeNull();
    return value;
  };
  const { project } = await status();
  const id = randomUUID();
  const sent = await request.post(`/api/sessions/${id}/messages`, {
    data: {
      content: 'Delegate one confirmation and finish.',
      cwd: project,
      create: true,
      runtime: 'codex',
    },
  });
  expect(sent.status()).toBe(202);
  const { sessionId } = (await sent.json()) as { sessionId: string };
  await expect.poll(status).toMatchObject({ parentRequests: 1, spawnHeld: true, childRequests: 0 });
  const session = await request.get(`/api/sessions/${sessionId}`);
  expect(session.ok()).toBe(true);
  expect(await session.json()).toMatchObject({ runtime: 'codex' });

  // The fixture pauses before spawning the helper, so the browser observes a
  // live chat before the helper lifecycle starts. The API launched the turn
  // because Codex's discovery UI requires a personal sign-in.
  const chat = new ChatPage(page);
  await chat.goto(sessionId);
  await expect(chat.turnRunning).toBeVisible();
  expect((await request.post(`${PROVIDER_URL}/fixture/spawn`)).status()).toBe(204);

  const transcript = chat.messageList.getByTestId('transcript-feed');
  const blocks = transcript.getByTestId('subagent-block');
  await expect(blocks).toHaveCount(1);
  await expect(blocks).toBeVisible();
  await expect(blocks).toHaveAttribute('data-status', 'running');
  await expect(blocks).toContainText(HELPER_LABEL);
  const taskId = (await blocks.getAttribute('data-task-id')) ?? '';
  expect(taskId).not.toBe('');
  const taskBar = page.getByRole('status', { name: '1 background task running', exact: true });
  await expect(taskBar).toBeVisible();
  await taskBar.getByRole('button', { name: 'Expand task details' }).click();
  const activeRows = taskBar.getByRole('button', { name: 'Stop task', exact: true }).locator('..');
  await expect(activeRows).toHaveCount(1);
  await expect(activeRows.getByText(HELPER_LABEL, { exact: true })).toBeVisible();
  const parentReply = transcript.getByText(PARENT_REPLY, { exact: true });
  await expect(parentReply).toHaveCount(0);

  // Record the running UI before waiting on the independently scheduled model request.
  await expect.poll(status).toMatchObject({
    waitIssued: true,
    childRequests: 1,
    helperHeld: true,
    released: false,
  });
  expect((await request.post(`${PROVIDER_URL}/fixture/release`)).status()).toBe(204);
  await chat.waitForTurnToEnd();
  const expectCompleted = async () => {
    await expect(parentReply).toBeVisible();
    await expect(blocks).toHaveCount(1);
    await expect(blocks).toBeVisible();
    await expect(blocks).toHaveAttribute('data-task-id', taskId);
    await expect(blocks).toHaveAttribute('data-status', 'complete');
    await expect(blocks).toContainText(HELPER_LABEL);
    await expect(page.getByRole('status', { name: /background tasks? running/i })).toHaveCount(0);
  };
  await expectCompleted();

  // Read the same parent transcript again without the original live stream.
  const parentUrl = page.url();
  await page.reload();
  await expect(page).toHaveURL(parentUrl);
  await expectCompleted();
  expect(await status()).toMatchObject({
    parentRequests: 3,
    childRequests: 1,
    helperHeld: false,
    parentReplyHeld: false,
    released: true,
  });
});
