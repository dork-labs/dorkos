/**
 * Tests for the feedback route (DOR-317, ADR 260713-143958 Phase 5; identity +
 * diagnostics plumbing per feedback-pipeline spec Parts 1-2, ADR 260803-205037).
 *
 * The route is thin over {@link sendFeedback}, so this proves wiring + response
 * shapes: valid submissions relay the forwarder's honest `{ ok }`, invalid
 * bodies are rejected with 400, identity is resolved from the verified session
 * ONLY (never the request body), and a server log excerpt is gathered only
 * under the documented conditions. The forwarder itself is covered by
 * feedback-reporter.test.ts; the excerpt's own scrubbing/bounding is covered by
 * log-excerpt.test.ts — this file proves the ROUTE wires them correctly.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFile } from 'node:fs/promises';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

// The `/api` chain reads login and the host settings from here; none are set.
vi.mock('../../services/core/config-manager.js', () => ({
  configManager: { get: vi.fn(), getDot: vi.fn() },
}));
vi.mock('../../services/core/feedback-reporter.js', () => ({
  sendFeedback: vi.fn(),
  resolveFeedbackIdentity: vi.fn(),
  listMyFeedback: vi.fn(),
}));
vi.mock('../../lib/log-excerpt.js', () => ({
  getRecentLogExcerpt: vi.fn(),
}));
vi.mock('../../lib/transcript-excerpt.js', () => ({
  getSessionTranscriptExcerpt: vi.fn(),
}));
vi.mock('../../services/rooms/messages/room-transcript-excerpt.js', () => ({
  getRoomTranscriptExcerpt: vi.fn(),
}));
// Who the reporter is in rooms. The real resolver reads the room service; the
// route only needs the id it hands over.
vi.mock('../room-caller.js', () => ({
  resolveCaller: vi.fn(),
}));
vi.mock('../../lib/dork-home.js', () => ({
  resolveDorkHome: vi.fn().mockReturnValue('/tmp/dork-test'),
}));
vi.mock('../../lib/version.js', () => ({
  SERVER_VERSION: '0.47.0',
  IS_DEV_BUILD: false,
}));

import {
  sendFeedback,
  resolveFeedbackIdentity,
  listMyFeedback,
} from '../../services/core/feedback-reporter.js';
import { getRecentLogExcerpt } from '../../lib/log-excerpt.js';
import { getSessionTranscriptExcerpt } from '../../lib/transcript-excerpt.js';
import { getRoomTranscriptExcerpt } from '../../services/rooms/messages/room-transcript-excerpt.js';
import { resolveCaller } from '../room-caller.js';
import feedbackRouter, { feedbackBodyRule } from '../feedback.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';

const fixtureTarget = swappableServer();

const mockSend = vi.mocked(sendFeedback);
const mockResolveIdentity = vi.mocked(resolveFeedbackIdentity);
const mockGetLogExcerpt = vi.mocked(getRecentLogExcerpt);
const mockListMyFeedback = vi.mocked(listMyFeedback);
const mockGetTranscript = vi.mocked(getSessionTranscriptExcerpt);
const mockGetRoomTranscript = vi.mocked(getRoomTranscriptExcerpt);
const mockResolveCaller = vi.mocked(resolveCaller);

/**
 * Build the test app. `sessionUser`, when passed, simulates what the session
 * gate would have set as `c.var.user` for an authenticated request — the route
 * never reads identity from anywhere else.
 */
function buildApp(sessionUser?: import('../../services/core/auth/session-gate.js').RequestUser) {
  return honoGroupListener(
    { path: '/api/feedback', routes: feedbackRouter },
    {
      bodyRules: [feedbackBodyRule],
      before: async (c, next) => {
        if (sessionUser) c.set('user', sessionUser);
        await next();
      },
    }
  );
}

describe('feedback route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveIdentity.mockResolvedValue(undefined);
    mockGetLogExcerpt.mockResolvedValue(undefined);
    mockGetTranscript.mockResolvedValue(undefined);
    mockGetRoomTranscript.mockResolvedValue(undefined);
    mockResolveCaller.mockReturnValue({ id: 'author-me' } as ReturnType<typeof resolveCaller>);
  });

  it('forwards a valid submission and relays ok:true', async () => {
    mockSend.mockResolvedValue({ ok: true });
    const res = await request(fixtureTarget.mount(buildApp()))
      .post('/api/feedback')
      .send({ kind: 'bug', message: 'it broke', contact: 'a@b.com', route: '/agents' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0]).toMatchObject({
      submission: { kind: 'bug', message: 'it broke', contact: 'a@b.com', route: '/agents' },
      dorkosVersion: '0.47.0',
    });
  });

  it('relays ok:false when the forwarder could not deliver (still 200, honest)', async () => {
    mockSend.mockResolvedValue({ ok: false });
    const res = await request(fixtureTarget.mount(buildApp()))
      .post('/api/feedback')
      .send({ kind: 'feedback', message: 'hello' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: false });
  });

  it('accepts the idea kind', async () => {
    mockSend.mockResolvedValue({ ok: true });
    const res = await request(fixtureTarget.mount(buildApp()))
      .post('/api/feedback')
      .send({ kind: 'idea', message: 'add dark mode' });
    expect(res.status).toBe(200);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty message with 400 and never calls the forwarder', async () => {
    const res = await request(fixtureTarget.mount(buildApp()))
      .post('/api/feedback')
      .send({ kind: 'bug', message: '' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_request');
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('rejects an unknown kind with 400', async () => {
    const res = await request(fixtureTarget.mount(buildApp()))
      .post('/api/feedback')
      .send({ kind: 'praise', message: 'nice' });
    expect(res.status).toBe(400);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('rejects unknown body keys (strict) with 400', async () => {
    const res = await request(fixtureTarget.mount(buildApp()))
      .post('/api/feedback')
      .send({ kind: 'bug', message: 'hi', surface: 'cockpit', distinctId: 'x' });
    expect(res.status).toBe(400);
    expect(mockSend).not.toHaveBeenCalled();
  });

  describe('agent callers (DOR-3506)', () => {
    it('refuses a caller presenting an agent token with 403, gathering and sending nothing', async () => {
      // An agent in a room could otherwise attach that room's messages to a
      // report with no person involved.
      mockSend.mockResolvedValue({ ok: true });
      mockGetRoomTranscript.mockResolvedValue({ text: 'room words', throughSeq: 4 });
      const res = await request(
        fixtureTarget.mount(buildApp({ userId: 'u1', credential: 'cookie' }))
      )
        .post('/api/feedback')
        .set('X-DorkOS-Agent', 'agent-token')
        .send({ kind: 'bug', message: 'hi', includeTranscript: true, roomId: 'room-1' });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('person_only');
      expect(mockGetRoomTranscript).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('refuses the older sessionId path for an agent too', async () => {
      mockGetTranscript.mockResolvedValue('chat words');
      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .set('X-DorkOS-Agent', 'agent-token')
        .send({ kind: 'bug', message: 'hi', includeTranscript: true, sessionId: 'sess-1' });

      expect(res.status).toBe(403);
      expect(mockGetTranscript).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('refuses an empty agent header, which still says a machine is calling', async () => {
      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .set('X-DorkOS-Agent', '')
        .send({ kind: 'feedback', message: 'hi' });

      expect(res.status).toBe(403);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('refuses before validating, so an agent learns nothing from the body', async () => {
      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .set('X-DorkOS-Agent', 'agent-token')
        .send({ kind: 'praise' });

      expect(res.status).toBe(403);
    });
  });

  describe('identity — resolved from the verified session only (ADR 260803-205037)', () => {
    it('rejects a client-supplied reporterEmail with 400 — the field does not exist on the submission', async () => {
      // The security boundary is structural: reporterEmail/reporterName have no
      // slot on FeedbackSubmissionSchema at all, so a client that tries to spoof
      // one is rejected outright by the strict allowlist, never silently ignored
      // and never reaching resolveFeedbackIdentity/sendFeedback.
      const res = await request(
        fixtureTarget.mount(buildApp({ userId: 'user_1', credential: 'cookie' }))
      )
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'hi', reporterEmail: 'attacker@evil.test' });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid_request');
      expect(mockResolveIdentity).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('resolves identity from res.locals.user and forwards it to sendFeedback', async () => {
      mockSend.mockResolvedValue({ ok: true });
      mockResolveIdentity.mockResolvedValue({
        userId: 'user_1',
        email: 'dorian@example.com',
        name: 'Dorian',
      });

      const res = await request(
        fixtureTarget.mount(buildApp({ userId: 'user_1', credential: 'cookie' }))
      )
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'hi' });

      expect(res.status).toBe(200);
      expect(mockResolveIdentity).toHaveBeenCalledWith('user_1');
      expect(mockSend.mock.calls[0][0]).toMatchObject({
        identity: { userId: 'user_1', email: 'dorian@example.com', name: 'Dorian' },
      });
    });

    it('never resolves or forwards identity when there is no session (auth off / anonymous)', async () => {
      mockSend.mockResolvedValue({ ok: true });

      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'hi' });

      expect(res.status).toBe(200);
      expect(mockResolveIdentity).not.toHaveBeenCalled();
      expect(mockSend.mock.calls[0][0]).toMatchObject({ identity: undefined });
    });

    it('skips the identity lookup when the submission asks to send anonymously — even with a verified session', async () => {
      // "Send anonymously" (design-decisions §3) withholds a verified identity on
      // purpose: the lookup never runs, so nothing derived from the session is
      // attached. Reverting the `!parsed.data.anonymous` guard turns this red.
      mockSend.mockResolvedValue({ ok: true });
      mockResolveIdentity.mockResolvedValue({
        userId: 'user_1',
        email: 'dorian@example.com',
        name: 'Dorian',
      });

      const res = await request(
        fixtureTarget.mount(buildApp({ userId: 'user_1', credential: 'cookie' }))
      )
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'hi', anonymous: true });

      expect(res.status).toBe(200);
      expect(mockResolveIdentity).not.toHaveBeenCalled();
      expect(mockSend.mock.calls[0][0]).toMatchObject({ identity: undefined });
    });
  });

  describe('transcript excerpt (feedback-pipeline spec Parts 5-6)', () => {
    it('gathers and attaches a transcript excerpt when the Conversation toggle asked for one', async () => {
      mockSend.mockResolvedValue({ ok: true });
      mockGetTranscript.mockResolvedValue('user: it broke\nassistant: looking');

      const res = await request(fixtureTarget.mount(buildApp())).post('/api/feedback').send({
        kind: 'bug',
        message: 'it crashed',
        sessionId: 'sess_123',
        includeTranscript: true,
      });

      expect(res.status).toBe(200);
      expect(mockGetTranscript).toHaveBeenCalledWith('sess_123');
      expect(mockSend.mock.calls[0][0]).toMatchObject({
        submission: { transcriptExcerpt: 'user: it broke\nassistant: looking' },
      });
    });

    it('does NOT gather a transcript when includeTranscript is not set', async () => {
      mockSend.mockResolvedValue({ ok: true });
      await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'it crashed', sessionId: 'sess_123' });
      expect(mockGetTranscript).not.toHaveBeenCalled();
    });

    it('does NOT gather a transcript when no sessionId is present', async () => {
      mockSend.mockResolvedValue({ ok: true });
      await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'it crashed', includeTranscript: true });
      expect(mockGetTranscript).not.toHaveBeenCalled();
    });

    it('never reads a transcript for an invalid submission (validation runs first)', async () => {
      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: '', sessionId: 'sess_123', includeTranscript: true });
      expect(res.status).toBe(400);
      expect(mockGetTranscript).not.toHaveBeenCalled();
    });

    it('leaves the submission unchanged when no excerpt was found', async () => {
      mockSend.mockResolvedValue({ ok: true });
      mockGetTranscript.mockResolvedValue(undefined);

      await request(fixtureTarget.mount(buildApp())).post('/api/feedback').send({
        kind: 'bug',
        message: 'it crashed',
        sessionId: 'sess_123',
        includeTranscript: true,
      });

      const submitted = mockSend.mock.calls[0][0] as {
        submission: { transcriptExcerpt?: string };
      };
      expect(submitted.submission.transcriptExcerpt).toBeUndefined();
    });

    it('never forwards a client-supplied transcriptExcerpt or serverLogExcerpt (server is the sole author)', async () => {
      // The schema bounds but does not scrub these; a client could send an
      // unscrubbed value. The server strips both before gathering, so a gather
      // miss (undefined below) leaves them ABSENT rather than surviving.
      // Removing `stripServerAuthoredFields` in the route turns this red.
      mockSend.mockResolvedValue({ ok: true });
      mockGetTranscript.mockResolvedValue(undefined);
      mockGetLogExcerpt.mockResolvedValue(undefined);

      await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({
          kind: 'bug',
          message: 'it crashed',
          sessionId: 'sess_123',
          includeTranscript: true,
          includeServerLogs: true,
          transcriptExcerpt: 'CLIENT unscrubbed /Users/dorian/secret sk-deadbeef00000000',
          diagnostics: {
            clientReport: { version: '0.47.0', platform: 'darwin-arm64', runtimes: [], flags: {} },
            serverLogExcerpt: 'CLIENT log leak /Users/dorian/.env',
          },
        });

      const submitted = mockSend.mock.calls[0][0] as {
        submission: { transcriptExcerpt?: string; diagnostics?: { serverLogExcerpt?: string } };
      };
      // The client values never survive — they are absent (gather returned nothing).
      expect(submitted.submission.transcriptExcerpt).toBeUndefined();
      expect(submitted.submission.diagnostics?.serverLogExcerpt).toBeUndefined();
    });

    it('forwards a client-supplied shellLogExcerpt (the shell is its only author)', async () => {
      // The one deliberate exception to "the server authors the diagnostics"
      // (DOR-2045): `main.log` belongs to the Electron main process, which the
      // server child cannot see at all, so the desktop shell gathers this one
      // and the client carries it. Widening the strip to cover it turns this red.
      mockSend.mockResolvedValue({ ok: true });
      mockGetTranscript.mockResolvedValue(undefined);
      mockGetLogExcerpt.mockResolvedValue(undefined);

      await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({
          kind: 'bug',
          message: 'the window keeps reloading itself',
          includeServerLogs: true,
          diagnostics: {
            clientReport: { version: '0.75.0', platform: 'darwin-arm64', runtimes: [], flags: {} },
            serverLogExcerpt: 'CLIENT log leak /Users/dorian/.env',
            shellLogExcerpt: '2026-09-14 15:25:25.123 info [renderer] Reloading the window.',
          },
        });

      const submitted = mockSend.mock.calls[0][0] as {
        submission: { diagnostics?: { serverLogExcerpt?: string; shellLogExcerpt?: string } };
      };
      expect(submitted.submission.diagnostics?.shellLogExcerpt).toBe(
        '2026-09-14 15:25:25.123 info [renderer] Reloading the window.'
      );
      // ...and its server-authored sibling is still stripped beside it.
      expect(submitted.submission.diagnostics?.serverLogExcerpt).toBeUndefined();
    });

    it('replaces a client-supplied transcriptExcerpt with the server-gathered one', async () => {
      mockSend.mockResolvedValue({ ok: true });
      mockGetTranscript.mockResolvedValue('user: it broke\nassistant: looking');

      await request(fixtureTarget.mount(buildApp())).post('/api/feedback').send({
        kind: 'bug',
        message: 'it crashed',
        sessionId: 'sess_123',
        includeTranscript: true,
        transcriptExcerpt: 'CLIENT unscrubbed /Users/dorian/secret',
      });

      const submitted = mockSend.mock.calls[0][0] as {
        submission: { transcriptExcerpt?: string };
      };
      expect(submitted.submission.transcriptExcerpt).toBe('user: it broke\nassistant: looking');
      expect(submitted.submission.transcriptExcerpt).not.toContain('/Users/dorian');
    });
  });

  describe('room transcript excerpt (DOR-2108)', () => {
    it('gathers the room’s excerpt as the reporter when the room chip asked for one', async () => {
      mockSend.mockResolvedValue({ ok: true });
      mockGetRoomTranscript.mockResolvedValue({ text: 'Sam: the board is empty', throughSeq: 3 });

      const res = await request(fixtureTarget.mount(buildApp())).post('/api/feedback').send({
        kind: 'bug',
        message: 'board broke',
        roomId: 'room-1',
        includeTranscript: true,
      });

      expect(res.status).toBe(200);
      expect(mockGetRoomTranscript).toHaveBeenCalledWith('room-1', 'author-me', undefined);
      expect(mockGetTranscript).not.toHaveBeenCalled();
      expect(mockSend.mock.calls[0][0]).toMatchObject({
        submission: { roomId: 'room-1', transcriptExcerpt: 'Sam: the board is empty' },
      });
    });

    it('holds the room to the newest message the preview showed', async () => {
      mockSend.mockResolvedValue({ ok: true });
      await request(fixtureTarget.mount(buildApp())).post('/api/feedback').send({
        kind: 'bug',
        message: 'x',
        roomId: 'room-1',
        roomThroughSeq: 41,
        includeTranscript: true,
      });
      expect(mockGetRoomTranscript).toHaveBeenCalledWith('room-1', 'author-me', 41);
    });

    it('reads the reporter as a reader, so a report needs no write session', async () => {
      mockSend.mockResolvedValue({ ok: true });
      await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'x', roomId: 'room-1', includeTranscript: true });
      expect(mockResolveCaller.mock.calls[0][1]).toBe('read');
    });

    it('does NOT read the room when the chip is off', async () => {
      mockSend.mockResolvedValue({ ok: true });
      await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'x', roomId: 'room-1' });
      expect(mockGetRoomTranscript).not.toHaveBeenCalled();
    });

    it('still sends the report when the reporter cannot be resolved', async () => {
      mockSend.mockResolvedValue({ ok: true });
      mockResolveCaller.mockImplementation(() => {
        throw new Error('unverified agent');
      });
      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'x', roomId: 'room-1', includeTranscript: true });
      expect(res.body).toEqual({ ok: true });
      expect(mockGetRoomTranscript).not.toHaveBeenCalled();
    });

    it('previews exactly the excerpt a send would attach', async () => {
      mockGetRoomTranscript.mockResolvedValue({ text: 'Sam: hi', throughSeq: 7 });
      const res = await request(fixtureTarget.mount(buildApp())).get(
        '/api/feedback/room-transcript?roomId=room-1'
      );
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ text: 'Sam: hi', throughSeq: 7 });
      expect(mockGetRoomTranscript).toHaveBeenCalledWith('room-1', 'author-me', undefined);
    });

    it('previews nothing for a room the reporter cannot see', async () => {
      const res = await request(fixtureTarget.mount(buildApp())).get(
        '/api/feedback/room-transcript?roomId=room-2'
      );
      expect(res.body).toEqual({ text: '', throughSeq: null });
    });

    it('refuses a preview with no room id', async () => {
      const res = await request(fixtureTarget.mount(buildApp())).get(
        '/api/feedback/room-transcript'
      );
      expect(res.status).toBe(400);
    });
  });

  describe('server log excerpt (feedback-pipeline spec Part 2)', () => {
    it('gathers and attaches a log excerpt for a bug report that asked for one', async () => {
      mockSend.mockResolvedValue({ ok: true });
      mockGetLogExcerpt.mockResolvedValue('warn: something scrubbed');

      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({
          kind: 'bug',
          message: 'it crashed',
          includeServerLogs: true,
          diagnostics: {
            clientReport: { version: '0.47.0', platform: 'darwin-arm64', runtimes: [], flags: {} },
          },
        });

      expect(res.status).toBe(200);
      expect(mockGetLogExcerpt).toHaveBeenCalledTimes(1);
      expect(mockSend.mock.calls[0][0]).toMatchObject({
        submission: {
          diagnostics: {
            clientReport: { version: '0.47.0' },
            serverLogExcerpt: 'warn: something scrubbed',
          },
        },
      });
    });

    it('does NOT gather a log excerpt when includeServerLogs is not set', async () => {
      mockSend.mockResolvedValue({ ok: true });
      await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({
          kind: 'bug',
          message: 'it crashed',
          diagnostics: {
            clientReport: { version: '0.47.0', platform: 'darwin-arm64', runtimes: [], flags: {} },
          },
        });
      expect(mockGetLogExcerpt).not.toHaveBeenCalled();
    });

    it('does NOT gather a log excerpt for a non-bug kind, even with includeServerLogs set', async () => {
      mockSend.mockResolvedValue({ ok: true });
      await request(fixtureTarget.mount(buildApp())).post('/api/feedback').send({
        kind: 'feedback',
        message: 'nice work',
        includeServerLogs: true,
      });
      expect(mockGetLogExcerpt).not.toHaveBeenCalled();
    });

    it('does NOT gather a log excerpt when the submission carries no diagnostics', async () => {
      mockSend.mockResolvedValue({ ok: true });
      await request(fixtureTarget.mount(buildApp())).post('/api/feedback').send({
        kind: 'bug',
        message: 'it crashed',
        includeServerLogs: true,
      });
      expect(mockGetLogExcerpt).not.toHaveBeenCalled();
    });

    it('never reads the log file for an invalid submission (validation runs first)', async () => {
      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: '', includeServerLogs: true });
      expect(res.status).toBe(400);
      expect(mockGetLogExcerpt).not.toHaveBeenCalled();
    });

    it('leaves the submission unchanged when no excerpt was found', async () => {
      mockSend.mockResolvedValue({ ok: true });
      mockGetLogExcerpt.mockResolvedValue(undefined);

      await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({
          kind: 'bug',
          message: 'it crashed',
          includeServerLogs: true,
          diagnostics: {
            clientReport: { version: '0.47.0', platform: 'darwin-arm64', runtimes: [], flags: {} },
          },
        });

      const submitted = mockSend.mock.calls[0][0] as {
        submission: { diagnostics?: { serverLogExcerpt?: string } };
      };
      expect(submitted.submission.diagnostics?.serverLogExcerpt).toBeUndefined();
    });
  });

  describe('GET /api/feedback/mine (feedback-pipeline Part 4)', () => {
    it('returns the items resolved by listMyFeedback', async () => {
      const items = [
        {
          id: 'row-1',
          kind: 'bug' as const,
          message: 'it broke',
          status: 'in_progress' as const,
          createdAt: '2026-08-01T00:00:00.000Z',
          hasScreenshot: false,
          hasTranscript: false,
        },
      ];
      mockListMyFeedback.mockResolvedValue(items);

      const res = await request(fixtureTarget.mount(buildApp())).get('/api/feedback/mine');

      expect(res.status).toBe(200);
      expect(res.body).toEqual(items);
      expect(mockListMyFeedback).toHaveBeenCalledWith({ dorkHome: '/tmp/dork-test' });
    });

    it('returns 502 when listMyFeedback throws (site unreachable or non-OK)', async () => {
      mockListMyFeedback.mockRejectedValue(new Error('Feedback tracking read failed: HTTP 500'));

      const res = await request(fixtureTarget.mount(buildApp())).get('/api/feedback/mine');

      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({
        code: 'upstream_unavailable',
        detail: 'Couldn’t reach the feedback service.',
      });
    });
  });

  describe('screenshot passthrough', () => {
    it('forwards an attached screenshot to the forwarder untouched', async () => {
      mockSend.mockResolvedValue({ ok: true });
      const dataUrl = 'data:image/webp;base64,QUJD';

      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'it broke', screenshot: { dataUrl } });

      expect(res.status).toBe(200);
      expect(mockSend.mock.calls[0][0].submission.screenshot).toEqual({ dataUrl });
    });

    it('rejects a screenshot whose data URL is not a supported inline image', async () => {
      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'it broke', screenshot: { dataUrl: 'https://e.com/x.png' } });

      expect(res.status).toBe(400);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe('pointed-at element passthrough (DOR-2232)', () => {
    it('forwards the element to the forwarder untouched', async () => {
      mockSend.mockResolvedValue({ ok: true });
      const element = { selector: '[data-testid="message-list"]', testId: 'message-list' };

      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'messages vanish', element });

      expect(res.status).toBe(200);
      expect(mockSend.mock.calls[0][0].submission.element).toEqual(element);
      expect(mockSend.mock.calls[0][0].submission.message).toBe('messages vanish');
    });

    it('refuses a bad element on its own account, not the report as a whole', async () => {
      mockSend.mockResolvedValue({ ok: true });
      const app = fixtureTarget.mount(buildApp());
      const body = (selector: string) => ({
        kind: 'bug',
        message: 'it broke',
        element: { selector },
      });

      // Paired, so this cannot pass on a schema that refuses every `element`:
      // the same report is accepted with a good selector and refused with an
      // empty one.
      expect((await request(app).post('/api/feedback').send(body('main'))).status).toBe(200);
      expect((await request(app).post('/api/feedback').send(body(''))).status).toBe(400);
      expect(mockSend).toHaveBeenCalledTimes(1);
    });

    it('accepts an element with only a selector', async () => {
      mockSend.mockResolvedValue({ ok: true });
      const res = await request(fixtureTarget.mount(buildApp()))
        .post('/api/feedback')
        .send({ kind: 'bug', message: 'it broke', element: { selector: 'main' } });

      expect(res.status).toBe(200);
      expect(mockSend.mock.calls[0][0].submission.element).toEqual({ selector: 'main' });
    });
  });

  /**
   * The body-size ceiling, which is a WIRING claim rather than a route claim:
   * `feedbackBodyRule` only raises the limit if the chain is handed it, because
   * the body is parsed before any route runs. Both are exercised here, because
   * the passing case alone would stay green if someone dropped the rule.
   */
  describe('JSON body limit', () => {
    /** A submission bigger than the app-wide 1 MB limit, as a screenshot-bearing one is. */
    function oversizedSubmission() {
      return {
        kind: 'bug' as const,
        message: 'it broke',
        screenshot: { dataUrl: `data:image/webp;base64,${'QUJD'.repeat(300_000)}` },
      };
    }

    /** Production's wiring: the chain parses this group's bodies with its rule. */
    function appWithScopedParserFirst() {
      return buildApp();
    }

    /** The regression: the chain is not handed the rule, so the app-wide limit applies. */
    function appWithScopedParserLast() {
      return honoGroupListener({ path: '/api/feedback', routes: feedbackRouter });
    }

    it('READS a body over 1 MB when the chain has the feedback rule', async () => {
      mockSend.mockResolvedValue({ ok: true });
      const body = oversizedSubmission();
      expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(1_048_576);

      const res = await request(fixtureTarget.mount(appWithScopedParserFirst()))
        .post('/api/feedback')
        .send(body);

      // 400, not 200: this body is deliberately over the schema's own screenshot
      // cap, so Zod refuses it. That is exactly the point — a 400 proves the
      // parser READ the body, where a 413 would mean it never got that far.
      expect(res.status).toBe(400);
    });

    it('413s the same body when the chain does not have the rule', async () => {
      mockSend.mockResolvedValue({ ok: true });

      const res = await request(fixtureTarget.mount(appWithScopedParserLast()))
        .post('/api/feedback')
        .send(oversizedSubmission());

      // Never read: the app-wide 1 MB parser rejected it. This is the regression
      // the wiring guards against.
      expect(res.status).toBe(413);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('the server hands the chain the feedback rule', async () => {
      // Structural rather than behavioural on purpose: the two tests above prove
      // the rule against the real chain, but neither can see the one line in
      // `http/hono-api.ts` that has to hand it over, and standing the whole
      // production app up for one assertion costs a page of singleton mocks.
      // This reds if someone drops the rule, which is the regression.
      const source = await readFile(new URL('../../http/hono-api.ts', import.meta.url), 'utf8');
      expect(source).toMatch(/bodyRules: \[feedbackBodyRule\b/);
    });

    it('accepts the largest schema-legal screenshot submission end to end', async () => {
      mockSend.mockResolvedValue({ ok: true });
      const prefix = 'data:image/webp;base64,';
      // Exactly at the shared schema's 850,000-char cap.
      const dataUrl = prefix + 'A'.repeat(850_000 - prefix.length);
      const body = { kind: 'bug' as const, message: 'it broke', screenshot: { dataUrl } };
      // Under the app-wide 1 MB limit, but by under 200 KB — thin enough that
      // the scoped parser's headroom is worth having rather than decorative.
      expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(1_048_576);

      const res = await request(fixtureTarget.mount(appWithScopedParserFirst()))
        .post('/api/feedback')
        .send(body);

      expect(res.status).toBe(200);
      expect(mockSend.mock.calls[0][0].submission.screenshot).toEqual({ dataUrl });
    });
  });
});
