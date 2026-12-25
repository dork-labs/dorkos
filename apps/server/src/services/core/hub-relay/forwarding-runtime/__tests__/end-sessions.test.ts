/**
 * A forwarding runtime's `endSessionsWhere` (spec `space-computer-contract`
 * §6.2, proof O20; W16): the chats of its runtime the computer's latest
 * status named, picked by the caller with no computer path offered, are
 * ended with one `sessions.end`; the computer's answer is the ids that ended;
 * away, nothing is sent.
 */
import { describe, expect, it } from 'vitest';
import type { LiveSessionRef } from '@dorkos/shared/agent-runtime';
import type { RelayError } from '@dorkos/shared/session-relay';
import { endRemoteSessions, type RemoteSessionEnds } from '../end-sessions.js';

const WARM = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const OTHER_AGENTS = '1b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const CODEX = '2b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

/** The computer's chats, and its connection: answering what it ended, or away. */
function computer(away = false) {
  const sent: unknown[] = [];
  const offered: LiveSessionRef[] = [];
  const ends: RemoteSessionEnds = {
    chats: () => [
      { sessionId: WARM, runtimeType: 'claude-code', cwd: '/home/agent/scout' },
      { sessionId: OTHER_AGENTS, runtimeType: 'claude-code', cwd: '/home/agent/scout' },
      { sessionId: CODEX, runtimeType: 'codex', cwd: '/home/agent/scout' },
    ],
    connection: () =>
      away
        ? null
        : {
            sendControl: async (_features, encode, parse) => {
              const { request } = JSON.parse(encode('c1')!) as {
                request: { sessionIds: string[] };
              };
              sent.push(request);
              const body = parse({ ended: request.sessionIds });
              return body === null
                ? { ok: false, error: { status: 502 } as RelayError }
                : { ok: true, body };
            },
          },
  };
  const belongs = (session: LiveSessionRef) => {
    offered.push(session);
    return session.sessionId === WARM;
  };
  return { ends, sent, offered, belongs };
}

describe('ending a remote agent’s warm chats', () => {
  it('sends sessions.end for the picked chats of this runtime, and answers what ended', async () => {
    const { ends, sent, offered, belongs } = computer();
    await expect(endRemoteSessions(ends, 'claude-code', belongs)).resolves.toEqual([WARM]);
    expect(sent).toEqual([{ op: 'sessions.end', sessionIds: [WARM] }]);
    // Only this runtime's chats are offered, and never with the computer's folder.
    expect(offered).toEqual([
      { sessionId: WARM, cwd: undefined },
      { sessionId: OTHER_AGENTS, cwd: undefined },
    ]);
  });

  it('sends nothing when nothing is picked, or while the computer is away', async () => {
    const none = computer();
    await expect(endRemoteSessions(none.ends, 'claude-code', () => false)).resolves.toEqual([]);
    expect(none.sent).toEqual([]);
    const away = computer(true);
    await expect(endRemoteSessions(away.ends, 'claude-code', away.belongs)).resolves.toEqual([]);
    expect(away.sent).toEqual([]);
  });
});
