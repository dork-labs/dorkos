import { expect, it, onTestFinished } from 'vitest';
import { toolTurnFixture } from './fixture.js';

it('RT-MOD-01: sends the saved model and effort on Codex app-server turns', async () => {
  const f = await toolTurnFixture();
  onTestFinished(() => f.close());
  f.runtime.ensureSession('s1', { cwd: f.desk, permissionMode: 'default' });

  async function send(effort?: 'high') {
    const events = [];
    const opts = { cwd: f.desk, forAgent: f.home, ...(effort && { effort }) };
    for await (const event of f.runtime.sendMessage('s1', 'hello', opts)) events.push(event.type);
    expect(events).not.toContain('error');
    expect(events.filter((type) => type === 'done')).toHaveLength(1);
  }

  await f.runtime.updateSession('s1', { model: 'fixed-model', effort: 'max' });
  await send();
  await f.runtime.updateSession('s1', { effort: 'low' });
  await send('high');
  await send();

  expect(await f.sessions.getSessionSettings('s1')).toMatchObject({
    model: 'fixed-model',
    effort: 'low',
  });
  expect(f.server.processes.flatMap((p) => p.requestsOf('turn/start'))).toMatchObject([
    { model: 'fixed-model', effort: 'xhigh' },
    { model: 'fixed-model', effort: 'high' },
    { model: 'fixed-model', effort: 'low' },
  ]);
}, 20_000);
