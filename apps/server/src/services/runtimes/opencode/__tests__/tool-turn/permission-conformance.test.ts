import { join } from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import { runtimeTurnPermissionConformance } from '@dorkos/test-utils';
import { permissionAsked, permissionRequest } from '../opencode-sse-fixtures.js';
import { toolTurnFixture } from './fixture.js';

runtimeTurnPermissionConformance('OpenCode', async () => {
  const fixture = await toolTurnFixture();
  onTestFinished(() => fixture.close());
  const sessionId = 's1';
  await fixture.runtime.updateSession(sessionId, { permissionMode: 'acceptEdits' });
  const replies = vi.mocked(fixture.sidecar.sdk.postSessionIdPermissionsPermissionId);
  const file = join(fixture.desk, 'fixture.txt');
  let sent = 0;
  let nativeId: string | undefined;

  return {
    sessionId,
    savedMode: 'acceptEdits',
    ordinary: { response: 'once', approvals: 0 },
    held: { response: 'reject', approvals: 1 },
    readSavedMode: (id) => fixture.sessions.storedPermissionModeOf(id),
    sendTurn: async (id, options) => {
      const number = ++sent;
      const permissionId = `edit-${number}`;
      const run = await fixture.start(options);
      const current = await fixture.nativeId();
      nativeId ??= current;
      try {
        expect(current).toBe(nativeId);
        expect(fixture.sidecar.client.session.create).toHaveBeenCalledTimes(1);
        expect(fixture.sidecar.client.session.promptAsync).toHaveBeenNthCalledWith(
          number,
          expect.objectContaining({ path: { id: nativeId } })
        );
        fixture.sidecar.emit(
          permissionAsked(
            permissionRequest(current, {
              id: permissionId,
              permission: 'edit',
              patterns: [file],
              metadata: { filepath: file },
            })
          )
        );
        await vi.waitFor(() =>
          expect(
            replies.mock.calls.length === number ||
              run.events.some((event) => event.type === 'approval_required')
          ).toBe(true)
        );
        const approval = run.events.find((event) => event.type === 'approval_required');
        if (approval) {
          expect(approval.data).toMatchObject({ toolCallId: permissionId, toolName: 'edit' });
          expect(replies).toHaveBeenCalledTimes(number - 1);
          expect(fixture.runtime.approveTool(id, permissionId, false)).toBe(true);
        }
        await vi.waitFor(() => expect(replies).toHaveBeenCalledTimes(number));
      } finally {
        await fixture.finish();
        await run.finished;
      }
      const reply = replies.mock.calls[number - 1]?.[0];
      expect(reply?.path).toEqual({ id: nativeId, permissionID: permissionId });
      const response = reply?.body?.response;
      if (response === undefined) throw new Error('Expected a native OpenCode permission response');
      return {
        events: run.events,
        boundary: {
          response,
          approvals: run.events.filter((event) => event.type === 'approval_required').length,
        },
      };
    },
  };
});
