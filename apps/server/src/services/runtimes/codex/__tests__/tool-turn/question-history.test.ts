import { expect, it, vi } from 'vitest';
import { driveReloadedHistory } from '../../../../session/__tests__/durable-turn-harness.js';
import { peekProjector } from '../../../../session/session-state-projector.js';
import { toolTurnFixture } from './fixture.js';

it('records Skip as a dismissed question after reload and sends no answer to Codex', async () => {
  const f = await toolTurnFixture();
  try {
    let reply: unknown;
    f.server.nextTurn(async (ctx) => {
      reply = await ctx.serverRequest('item/tool/requestUserInput', {
        itemId: 'ask-color',
        questions: [{ id: 'color', header: 'Color', question: 'Which color?' }],
      });
      ctx.complete();
    });
    f.runtime.ensureSession('s1', { cwd: f.home, permissionMode: 'default' });
    const history = driveReloadedHistory(f.runtime, 's1', 'Ask me', f.home);
    try {
      await vi.waitFor(() =>
        expect(peekProjector('s1')?.getPendingInteractions()).toMatchObject([
          { id: 'ask-color', type: 'question' },
        ])
      );
      expect(f.runtime.submitAnswers('s1', 'ask-color', {})).toBe(true);
    } finally {
      if (peekProjector('s1')?.getPendingInteractions().length)
        await f.runtime.interruptQuery('s1');
    }
    const tools = (await history).flatMap((message) => message.toolCalls ?? []);
    expect(reply).toEqual({ answers: {} });
    expect(tools).toMatchObject([
      { toolName: 'AskUserQuestion', questionOutcome: 'denied', status: 'error' },
    ]);
    expect(tools[0].approvalOutcome).toBeUndefined();
    expect(tools[0].answers).toBeUndefined();
  } finally {
    await f.close();
    vi.restoreAllMocks();
  }
});
