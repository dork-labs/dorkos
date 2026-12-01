import { createOpencodeClient } from '@opencode-ai/sdk';
import { expect, it, vi } from 'vitest';
import { OpenCodeCommandRequest } from '../tool-turn/command-request.js';
import { messageUpdated, userMessage } from './opencode-sse-fixtures.js';

it.each([400, 404])(
  'keeps a submitted command owned after an unconfirmed HTTP %i',
  async (status) => {
    const sessionID = 'ses_greeting';
    const messageID = 'msg_greeting';
    const fetch = vi.fn(async () => Response.json({ name: 'NativeError' }, { status }));
    const sdk = createOpencodeClient({ baseUrl: 'http://scripted.example.test', fetch });
    const release = vi.fn(async () => undefined);
    const bind = vi.fn(async () => ({
      messageID,
      release,
      send: () =>
        sdk.session.command({
          path: { id: sessionID },
          body: { command: 'greeting', arguments: 'Sam', messageID },
        }),
    }));
    const emit = vi.fn();
    const commit = vi.fn();
    const owner = new OpenCodeCommandRequest({ bind }, emit);
    await owner.bind(sessionID, { parts: [] });
    owner.send(sessionID, commit);
    await vi.waitFor(() =>
      expect(emit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'system_status' })
      )
    );
    expect(commit).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    owner.observe(messageUpdated(userMessage(sessionID, messageID)));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    await owner.close();
    expect(release).toHaveBeenCalledTimes(1);
  }
);
