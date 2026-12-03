import { expect, it, onTestFinished } from 'vitest';
import { scriptedRunner } from './room-test-harness.js';
import { postFromToolAs } from './room-viewers.js';
import { boot } from './room-waiting-runs.fixtures.js';

it('links an early reply only when its verified chat matches the active room seat', async () => {
  const runner = scriptedRunner(() => null);
  const { h, rooms, ana, ask } = boot(runner, { count: 1 });
  onTestFinished(() => {
    h.record.worker.stop();
    h.db.$client.close();
  });
  const room = rooms[0]!;
  const post = (text: string, callerSessionId: string, callerAgentVerified = true) =>
    postFromToolAs(h.service, room.id, {
      authorId: ana,
      text,
      callerSessionId,
      callerAgentVerified,
    });
  const run = runner.run.bind(runner);
  // The seat already exists, but the first frame has not returned a canonical
  // id to onSessionBound. An early reply must not mark the claim as bound.
  runner.run = (request) => {
    post('First reply', request.sessionId!);
    post('From another chat', 'another-chat');
    post('No verified caller', request.sessionId!, false);
    return run(request);
  };
  const trigger = ask(room);
  await h.service.triggersIdle();
  const sessionId = h.store.getRoomSession(room.id, ana);
  expect(sessionId).toBeTruthy();
  const entries = h.service.listEntries(room.id, h.viewer, { limit: 20 });
  expect(
    entries
      .filter((entry) => entry.authorId === ana)
      .map((entry) => [entry.body.text, entry.body.answersEntryId, entry.sessionId])
  ).toEqual([
    ['First reply', trigger.id, sessionId],
    ['From another chat', trigger.id, null],
    ['No verified caller', trigger.id, null],
  ]);
  const outside = post('After the turn', sessionId!);
  expect(outside.sessionId).toBeNull();
  expect(outside.body.answersEntryId).toBeUndefined();
});
