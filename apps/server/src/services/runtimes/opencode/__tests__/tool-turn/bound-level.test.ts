import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { permissionAsked, permissionRequest } from '../opencode-sse-fixtures.js';
import { toolTurnFixture } from './fixture.js';

describe('an OpenCode turn bound at a looser level than its chat', () => {
  it('runs a chat set to ask at its own mode when the turn is bound at Full', async () => {
    const f = await toolTurnFixture();
    onTestFinished(() => f.close());
    f.runtime.ensureSession('s1', { cwd: f.desk, permissionMode: 'default' });
    const run = await f.start({ permissionCeiling: { asks: 'never', reach: 'everything' } });
    expect((await f.caller()).read()).toMatchObject({
      effectiveMode: 'default',
      chosenMode: 'default',
    });
    f.sidecar.emit(
      permissionAsked(
        permissionRequest(await f.nativeId(), {
          id: 'own-mode',
          permission: 'bash',
          metadata: { command: 'printf owned' },
        })
      )
    );
    await vi.waitFor(() =>
      expect(run.events.some((e) => e.type === 'approval_required')).toBe(true)
    );
    await f.finish();
    await run.finished;
  });
});
