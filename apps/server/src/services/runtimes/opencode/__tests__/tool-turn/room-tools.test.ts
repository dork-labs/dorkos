import { symlink } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { logger } from '../../../../../lib/logger.js';
import { DORKOS_MCP_SERVER_NAME } from '../../../../core/tool-names/tool-names.js';
import { warnIfTurnCannotPost } from '../../../../session/turn-port/room-launch-guards.js';
import { toolTurnFixture } from './fixture.js';

it.each(['connected', 'failed'] as const)(
  'diagnoses room posting from the first OpenCode registration through an alias (%s)',
  async (status) => {
    const f = await toolTurnFixture();
    onTestFinished(() => f.close());
    const cwd = path.join(f.home, 'alias');
    await symlink(f.desk, cwd, 'junction');
    const roomTurn = {
      roomId: 'room-1',
      authorId: 'author-1',
      turnId: 'turn-1',
      agentPath: f.home,
      cwd,
    };
    const warn = vi.spyOn(logger, 'warn');
    onTestFinished(() => warn.mockRestore());
    const warnings = () =>
      warn.mock.calls.filter(([message]) => message.includes('no way to post'));
    const { mcp } = f.sidecar.client;
    const register = mcp.add.getMockImplementation()!;
    mcp.add.mockImplementation(async (request) => {
      if (status === 'failed' && request.body.name === DORKOS_MCP_SERVER_NAME)
        throw new Error('Fixture registration unavailable');
      return register(request);
    });

    await warnIfTurnCannotPost({
      runtime: f.sessions.get('opencode'),
      cwd,
      agentPath: f.home,
      sessionId: 's1',
    });
    const earlyWarnings = warnings().length;
    f.runtime.ensureSession('s1', { cwd, permissionMode: 'default' });
    const turn = await f.start({ cwd, roomTurn });
    await f.finish();
    await turn.finished;

    const additions = mcp.add.mock.calls.filter(
      ([request]) => request.body.name === DORKOS_MCP_SERVER_NAME
    );
    expect(additions.length).toBe(1);
    expect(additions[0]![0]).toMatchObject({ query: { directory: f.desk } });
    expect(turn.events.some(({ type }) => type === 'done')).toBe(true);
    expect(earlyWarnings).toBe(0);
    expect(warnings()).toHaveLength(status === 'connected' ? 0 : 1);
    if (status === 'failed') expect(warnings()[0]![1]).toMatchObject({ sessionId: 's1' });
  }
);
