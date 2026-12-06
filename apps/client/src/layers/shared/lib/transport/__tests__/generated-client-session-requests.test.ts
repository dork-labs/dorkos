/**
 * The session and account calls that moved onto the generated API client
 * (DOR-5473) send the requests their hand-written calls did: method, URL and
 * body, JSON typing, the cookie, and the window's own `X-Client-Id` where one
 * was sent.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAccountMethods } from '../account-methods';
import { createSessionMethods } from '../session-methods';
import { answer } from './request-stub';

afterEach(() => vi.unstubAllGlobals());

const chats = createSessionMethods('/api', () => 'window-1', new Map(), new Map());
const accounts = createAccountMethods('/api');
const S = '/api/sessions';

/** Calls that name this window in their own `X-Client-Id` header. */
const ownHeader: Record<string, () => Promise<unknown>> = {
  [`POST ${S}/s1/opened`]: () => chats.markSessionOpened('s1'),
  [`PATCH ${S}/s1/queue/m%2F1 {"content":"x"}`]: () =>
    chats.updateQueuedMessage('s1', 'm/1', { content: 'x' }),
  [`DELETE ${S}/s1/queue/m%2F1`]: () => chats.removeQueuedMessage('s1', 'm/1'),
};

const plain: Record<string, () => Promise<unknown>> = {
  // The rail reads one page of 200 chats; a project filter goes first.
  [`GET ${S}?cwd=%2Fp&limit=200`]: () => chats.listSessions('/p'),
  [`GET ${S}?limit=200`]: () => chats.listSessions(),
  [`GET ${S}/recent`]: () => chats.listRecentSessions(),
  [`GET ${S}/recent?limit=5&touchedSince=2026-01-01T00%3A00%3A00Z`]: () =>
    chats.listRecentSessions(5, '2026-01-01T00:00:00Z'),
  [`GET ${S}/daily-counts?days=7`]: () => chats.getSessionDailyCounts(7),
  [`GET ${S}/s1/messages?cwd=%2Fp&packageCommandMessageId=m%2F1&packageCommandSource=restored`]:
    () =>
      chats.getMessages('s1', '/p', {
        packageCommandMessageId: 'm/1',
        packageCommandSource: 'restored',
      }),
  [`GET ${S}/pending-interactions`]: () => chats.listPendingInteractions(),
  // The session id is escaped now; the hand-written call sent it raw.
  [`GET ${S}/chat%20a/chat-messages`]: () => chats.getChatActivity('chat a'),
  [`GET ${S}/s1/runtime-type`]: () => chats.getSessionRuntimeType('s1'),
  [`GET ${S}/s1/settings`]: () => chats.getStoredSessionSettings('s1'),
  [`POST ${S}/s1/interrupt`]: () => chats.interruptSession('s1'),
  [`POST ${S}/s1/interrupt {"expectedRunId":"01M8ZTWNMWH3GTS6QW70N5S4YW"}`]: () =>
    chats.interruptSession('s1', '01M8ZTWNMWH3GTS6QW70N5S4YW'),
  [`POST ${S}/s1/mcp-app/resource {"serverName":"fs","uri":"ui://a"}`]: () =>
    chats.fetchMcpAppResource('s1', { serverName: 'fs', uri: 'ui://a' }),
  [`GET ${S}/s1/continue-options`]: () => accounts.getContinueOptions('s1'),
  [`POST ${S}/s1/continue {"account":"a2","model":"sonnet","runtime":"codex"}`]: () =>
    accounts.continueSession('s1', { account: 'a2', model: 'sonnet', runtime: 'codex' }),
  [`POST ${S}/s1/wait {"autoResume":true}`]: () =>
    accounts.waitForReset('s1', { autoResume: true }),
  [`DELETE ${S}/s1/continue`]: () => accounts.cancelAutoContinue('s1'),
  [`GET ${S}/s1/limit-history`]: () => accounts.getLimitHistory('s1'),
};

describe('session calls on the generated client', () => {
  it.each([
    ...Object.entries(ownHeader).map(([sent, call]) => [sent, call, 'window-1'] as const),
    ...Object.entries(plain).map(([sent, call]) => [sent, call, null] as const),
  ])('%s', async (sent, call, clientId) => {
    const fetchMock = answer({});
    // `{}` may not parse as the method's answer; only the request matters here.
    await call().catch(() => undefined);
    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = new Headers(init?.headers);
    const body = init?.body === undefined ? '' : ` ${String(init.body)}`;
    expect(`${init?.method ?? 'GET'} ${String(url)}${body}`).toBe(sent);
    expect(headers.get('X-Client-Id')).toBe(clientId);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(init?.credentials).toBe('include');
  });
});
