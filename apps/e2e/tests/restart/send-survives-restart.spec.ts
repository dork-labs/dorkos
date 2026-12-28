import { readFileSync } from 'node:fs';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from '../../fixtures';
import type { AgentSendAnswer } from '@dorkos/shared/agent-send-schemas';
import {
  BOOT_MS,
  FINISHED,
  RECOVERY_MS,
  STEP_MS,
  boot,
  historyOf,
  killForReal,
  newRestartHome,
  removeRestartHome,
  runsOf,
  type OwnServer,
} from './own-server';

/**
 * A real kill of the server neither loses nor doubles a direct send (spec
 * `send-to-an-agent` §4.6: P8 while the run is a queue row and before its
 * caller is answered, P8b, and P9's kill case; DOR-5319).
 *
 * One send's turn is working and a second waits behind it, its caller still
 * waiting for the answer, when the server dies. After the restart each key
 * still answers its first run, the waiting send runs once with its words
 * byte for byte, and the words of the turn that died are never sent again.
 *
 * The points no process kill can be aimed at (before the commit, and before
 * the hand-over) are in `restart-matrix-direct-send.test.ts`. Why this is
 * slow, and why it runs in the `restart` project: `turn-survives-restart.spec.ts`.
 */

/** Words with what a careless copy loses: two spaces, a line break, letters beyond ASCII. */
const WAITING_WORDS = 'Count  the boats\n– and the ferries, señor ⛴';
const WORKING_WORDS = 'Check the harbour lights';

test.describe('a real kill of the server', () => {
  test('neither loses nor doubles a direct send', async ({ request }, testInfo) => {
    test.setTimeout(BOOT_MS * 2 + RECOVERY_MS + 60_000);
    const { dorkHome, log, port } = await newRestartHome();
    const started: OwnServer[] = [];
    let agentDir: string | undefined;

    try {
      const firstBoot = await boot(dorkHome, port, log, started);
      const { origin } = firstBoot;
      const seeded = await request.post(`${origin}/api/test/seed-agent`, {
        data: { instance: `send-${port}` },
      });
      expect(seeded.ok(), await seeded.text()).toBe(true);
      const agent = (await seeded.json()) as { agentDir: string; agentId: string };
      agentDir = agent.agentDir;
      const bodyOf = (words: string, idempotencyKey: string) => ({
        to: agent.agentId,
        words,
        conversationKey: 'nightly',
        idempotencyKey,
      });
      // A first send opens the chat, so the turn that keeps working can be set for it
      // alone. In this boot only: after the restart every turn echoes what it was sent.
      const opening = await send(request, origin, {
        ...bodyOf('Open the harbour log', 'opening'),
        waitSeconds: 20,
      });
      expect(opening.reply).toBeDefined();
      const chat = opening.chat.replace('dork:chat:', '');
      await request.post(`${origin}/api/test/scenario`, {
        data: { name: 'long-turn', sessionId: chat },
      });
      const working = await send(request, origin, bodyOf(WORKING_WORDS, 'working'));
      expect(working.chat).toBe(opening.chat);
      const statuses = async () =>
        (await runsOf(request, origin, chat)).map((run) => [run.status, !!run.queueMessageId]);
      await expect.poll(statuses, { timeout: STEP_MS }).toEqual([['running', expect.anything()]]);

      // Accepted, saved and waiting as a queue row; its caller is owed the answer.
      let answered = false;
      const waitingCall = fetch(`${origin}/api/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...bodyOf(WAITING_WORDS, 'waiting'), waitSeconds: 60 }),
      }).then(
        () => (answered = true),
        () => undefined
      );
      await expect.poll(statuses, { timeout: STEP_MS }).toEqual([
        ['running', expect.anything()],
        ['queued', true],
      ]);
      const waitingRun = (await runsOf(request, origin, chat))[1]!;

      await killForReal(firstBoot);
      await waitingCall;
      expect(answered).toBe(false);

      const { origin: second } = await boot(dorkHome, port, log, started);
      expect(await send(request, second, bodyOf(WAITING_WORDS, 'waiting'))).toMatchObject({
        repeat: true,
        runId: waitingRun.id,
        chat: working.chat,
      });
      expect(await send(request, second, bodyOf(WORKING_WORDS, 'working'))).toMatchObject({
        repeat: true,
        runId: working.runId,
      });

      const readRun = async (runId: string) => {
        const res = await request.get(`${second}/api/runs/${runId}`);
        expect(res.ok(), await res.text()).toBe(true);
        return (await res.json()) as { status: string; ending?: string };
      };
      await expect
        .poll(
          async () => ({
            waiting: FINISHED.has((await readRun(waitingRun.id)).status),
            open: (await runsOf(request, second, chat)).filter((run) => !FINISHED.has(run.status))
              .length,
          }),
          { timeout: RECOVERY_MS, intervals: [1_000], message: 'the chat never settled' }
        )
        .toEqual({ waiting: true, open: 0 });

      expect(await readRun(waitingRun.id)).toMatchObject({ ending: 'completed' });
      expect(await readRun(working.runId)).toMatchObject({ ending: 'process_died' });

      const history = await historyOf(request, second, chat, agentDir);
      const said = (role: string, text: string) =>
        history.filter((message) => message.role === role && message.content.includes(text)).length;
      expect(said('user', WAITING_WORDS)).toBe(1);
      expect(said('assistant', `Echo: ${WAITING_WORDS}`)).toBe(1);
      expect(said('assistant', `Echo: ${WORKING_WORDS}`)).toBe(0);
    } catch (err) {
      await testInfo.attach('server.log', { body: readFileSync(log), contentType: 'text/plain' });
      throw err;
    } finally {
      await removeRestartHome(started, dorkHome, agentDir);
    }
  });
});

/** Send to an agent as the person at this computer. */
async function send(
  request: APIRequestContext,
  origin: string,
  data: Record<string, unknown>
): Promise<AgentSendAnswer> {
  const res = await request.post(`${origin}/api/messages`, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as AgentSendAnswer;
}
