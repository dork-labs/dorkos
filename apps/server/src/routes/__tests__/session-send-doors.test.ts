/**
 * Who may send a chat a message, on both of `sessions.send_message`'s doors: its own path and
 * `/invoke`. Each caller's turn carries what holds that caller, a window missing its person's
 * session is asked for one first, and DorkOS credits are the owner's to name. What the send then
 * does is in `sessions-trigger.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { filesRefusal } from '../../lib/program-reach/file-doors.js';
import { installProgramReach, LOWEST_LEVEL } from '../../lib/program-reach/program-reach.js';
import {
  setSendMessageControl,
  type SendMessageControl,
} from '../../services/core/runtime-doors/chat-turns/send-message-capability.js';
import { chatDoorGroup } from './chat-read-routes.js';
import { roomAuthorInstall, type CallerKind } from './room-author-harness.js';

const CHAT = '00000000-0000-4000-8000-0000000000db';
const REST = `/api/sessions/${CHAT}/messages`;
const INVOKE = '/api/capabilities/sessions.send_message/invoke';
const RECEIPT = {
  sessionId: CHAT,
  messageId: 'msg-1',
  outcome: { messageId: 'msg-1', requested: 'queue', applied: 'queue' },
  queuePosition: 1,
} as const;

const install = roomAuthorInstall(() => [chatDoorGroup()]);
const keySite = swappableServer();
const send = vi.fn<SendMessageControl['send']>();
const mayReadChat = vi.fn<SendMessageControl['mayReadChat']>();
const isUnusedId = vi.fn<SendMessageControl['isUnusedId']>();

type Door = 'rest' | 'invoke';

/** Send as one caller, through one door. */
async function sendAs(
  kind: CallerKind,
  door: Door,
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {}
) {
  const words = { content: 'Draft the notes.', ...body };
  return door === 'rest'
    ? install.as(kind, 'post', REST).set(headers).send(words)
    : install
        .as(kind, 'post', INVOKE)
        .set(headers)
        .send({ id: CHAT, ...words });
}

/** Send with a key that has this row, through one door. */
async function sendWithKey(
  row: { reach: 'own' | 'all'; levelJson?: string; files?: boolean },
  door: Door,
  body: Record<string, unknown> = {}
) {
  installPrograms([{ id: 'made-up-key', row }]);
  keySite.mount(
    honoGroupListener(chatDoorGroup(), {
      before: async (c, next) => {
        c.set('user', keyUser('made-up-key'));
        await next();
      },
    })
  );
  const words = { content: 'Draft the notes.', ...body };
  return door === 'rest'
    ? request(keySite.server).post(REST).send(words)
    : request(keySite.server)
        .post(INVOKE)
        .send({ id: CHAT, ...words });
}

beforeEach(() => {
  send.mockReset().mockResolvedValue(RECEIPT);
  mayReadChat.mockReset().mockReturnValue(true);
  isUnusedId.mockReset().mockResolvedValue(false);
  setSendMessageControl({
    send,
    mayReadChat,
    // The caller's own rule, for a chat with no folder yet.
    folderRefusal: (launch, _chatId, folders) => launch.folderRefusal(undefined, folders),
    isUnusedId,
  });
});

afterEach(() => {
  setSendMessageControl(undefined);
  installProgramReach(null);
});

describe.each([
  ['rest', 202],
  ['invoke', 200],
] as const)('sending a chat a message on the %s door', (door, accepted) => {
  it('takes the person’s message, as theirs and with no limit', async () => {
    const res = await sendAs('person, login on', door, {}, { 'X-Client-Id': 'window-1' });
    expect([res.status, res.body]).toEqual([accepted, RECEIPT]);
    expect(send.mock.lastCall![0]).toMatchObject({
      chatId: CHAT,
      request: { content: 'Draft the notes.' },
      windowId: 'window-1',
      launch: { launcher: { kind: 'person' } },
    });
    expect(send.mock.lastCall![0].launch.permissionCeiling).toBeUndefined();
  });

  it('holds a message from the network to a limit', async () => {
    expect((await sendAs('network', door)).status).toBe(accepted);
    expect(send.mock.lastCall![0].launch.permissionCeiling).toBeDefined();
  });

  it('runs an agent’s message as that agent', async () => {
    expect((await sendAs('verified agent', door)).status).toBe(accepted);
    expect(send.mock.lastCall![0].launch.launcher).toMatchObject({
      kind: 'agent',
      agentPath: '/agents/ana',
    });
  });

  it.each([
    ['no level', undefined, LOWEST_LEVEL],
    ['Full autonomy', PROGRAM_LEVELS['Full autonomy'], PROGRAM_LEVELS['Full autonomy']],
  ])('takes a key with %s, and holds its turn there', async (_name, level, held) => {
    const row = { reach: 'all', ...(level && { levelJson: JSON.stringify(level) }) } as const;
    expect((await sendWithKey(row, door)).status).toBe(accepted);
    expect(send.mock.lastCall![0].launch).toMatchObject({
      launcher: { kind: 'program', keyId: 'made-up-key' },
      permissionCeiling: held,
    });
  });

  it('never lets a key that reaches only its own chats open one by name', async () => {
    const res = await sendWithKey({ reach: 'own' }, door, { create: true });
    expect([res.status, res.body.code]).toEqual([404, 'session_not_found']);
    expect(send).not.toHaveBeenCalled();
  });

  it('takes a folder no agent has from a key with files only, asked before it looks there', async () => {
    const elsewhere = { create: true, cwd: '/made-up/elsewhere' };
    const refused = await sendWithKey({ reach: 'all', files: false }, door, elsewhere);
    expect([refused.status, refused.body.code, refused.body.detail]).toEqual([
      403,
      'forbidden',
      filesRefusal('folder', 'all').error,
    ]);
    expect(isUnusedId).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect((await sendWithKey({ reach: 'all', files: true }, door, elsewhere)).status).toBe(
      accepted
    );
  });

  it('asks a window with no session for the person first', async () => {
    const res = await sendAs('person, login off', door, {}, { 'X-Client-Id': 'window-1' });
    expect([res.status, res.body.code]).toEqual([401, 'person_session_required']);
    expect(send).not.toHaveBeenCalled();
  });

  it('answers a chat the caller may not read as one that does not exist', async () => {
    mayReadChat.mockReturnValue(false);
    const res = await sendAs('verified agent', door, { create: true });
    expect([res.status, res.body.code]).toEqual([404, 'session_not_found']);
    expect(send).not.toHaveBeenCalled();
  });

  it('lets an agent start a chat under an unused id, and only when it says so', async () => {
    mayReadChat.mockReturnValue(false);
    isUnusedId.mockResolvedValue(true);
    expect((await sendAs('verified agent', door, { create: true })).status).toBe(accepted);
    expect((await sendAs('verified agent', door)).status).toBe(404);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(['verified agent', 'unverified token', 'a key with Full autonomy'] as const)(
    'refuses DorkOS credits to a caller that is no person: %s',
    async (kind) => {
      const body = { account: 'dorkos-credits' };
      const levelJson = JSON.stringify(PROGRAM_LEVELS['Full autonomy']);
      const res =
        kind === 'a key with Full autonomy'
          ? await sendWithKey({ reach: 'all', levelJson }, door, body)
          : await sendAs(kind, door, body);
      expect([res.status, res.body.code, res.body.detail]).toEqual([
        403,
        'person_only',
        'Only you can run a chat on your DorkOS credits, from the DorkOS app.',
      ]);
      expect(send).not.toHaveBeenCalled();
    }
  );

  it('lets the owner name DorkOS credits', async () => {
    const res = await sendAs('person, login on', door, { account: 'dorkos-credits' });
    expect(res.status).toBe(accepted);
    expect(send.mock.lastCall![0].request.account).toBe('dorkos-credits');
  });

  it('refuses an agent a DorkOS model account, and takes a runtime’s own', async () => {
    const refused = await sendAs('verified agent', door, { account: 'doe:made-up' });
    expect(refused.status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    expect((await sendAs('verified agent', door, { account: 'work' })).status).toBe(accepted);
  });
});
