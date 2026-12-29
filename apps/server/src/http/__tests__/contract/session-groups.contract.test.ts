/**
 * Contract for the session routes (`/api/sessions`), which move to Hono in
 * DOR-2816: the session list and its reads, the 202 message trigger, the
 * per-session queue, answering a prompt, the session canvas, continuing on
 * another account, the DevTools sinks and the recording upload, turn images,
 * stopping, and the durable per-session event stream. That PR must pass this
 * file unchanged.
 *
 * The stream is the public integration contract
 * (`docs/integrations/sse-protocol.mdx`), and no browser spec reads it, so
 * this file is its only guard. It pins the bytes: the head, the snapshot first
 * on a cold connect, the `id:` line on every live frame, and a resume that
 * replays exactly the frames after its cursor, in order and with no gap.
 *
 * Three servers, all on the test-mode runtime:
 *
 * 1. Login off, nothing set up: the shapes and refusals each route gives a
 *    session nobody started, validation, the boundary, and the chain's
 *    refusals (a foreign host, a wrong origin, malformed and oversize JSON).
 * 2. Login off, driven by hand: chats a person and an agent start, what an
 *    agent may not read or decide, a busy session's lock and queue, a prompt
 *    answered, and the stream.
 * 3. Login on: no credential is refused at the gate; the owner's cookie reads
 *    and streams.
 *
 * Every chat runs in a folder under the git-ignored `.temp/` at the repository
 * root (the server's directory boundary); the test-mode runtime keeps its
 * transcripts in memory.
 */
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  BOOT_HOOK_TIMEOUT_MS,
  bootComposedServer,
  checkContractCase,
  contractSuite,
  SERVER_ORIGIN,
  type ComposedServer,
  stepUpAt,
  confirmSetupAnswer,
} from './harness.js';
import { problemBody, validationProblemBody } from '@dorkos/http-kit';

/** The repository root: the composed server's directory boundary. */
const REPO_ROOT = realpathSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..')
);
/** The folder every chat in this file runs in, git-ignored. */
const WORK = path.join(REPO_ROOT, '.temp', `contract-sessions-${randomUUID().slice(0, 8)}`);
mkdirSync(WORK, { recursive: true });
afterAll(() => rmSync(WORK, { recursive: true, force: true }));

const S = '/api/sessions';
const JSON_TYPE = { 'content-type': /^application\/json\b/ };
const PROBLEM_TYPE = { 'content-type': /^application\/problem\+json$/ };
const NOT_FOUND = problemBody('not_found', {
  detail: 'This server has no API route at that path.',
});
const SESSION_NOT_FOUND = problemBody('session_not_found');
/** The same refusal from a capability the mount serves, which repeats its title as the detail. */
const MOUNT_SESSION_NOT_FOUND = { ...SESSION_NOT_FOUND, detail: SESSION_NOT_FOUND.title };
const SESSION_CWD_REQUIRED = problemBody('session_not_found', {
  detail: "Couldn't place this chat. Pass ?cwd= with its project folder.",
});
/** A body that failed its schema, as a problem document: the fields ride in `issues`. */
const SCHEMA_REFUSED = z
  .object({
    code: z.literal('invalid_request'),
    status: z.literal(400),
    issues: z.object({}).loose(),
  })
  .loose();
/** A chat id that does not parse, from a route that answers problem documents. */
const BAD_CHAT_ID = problemBody('invalid_request', { detail: 'That chat id isn’t valid.' });
/** A canvas document the session does not hold. */
const NO_SUCH_DOCUMENT = problemBody('not_found', { detail: 'No such document on this canvas' });
/** An agent header this machine never minted: the caller is a machine, unverified. */
const AGENT = { 'X-DorkOS-Agent': 'not-a-real-token' };
const MALFORMED_JSON = z.object({ code: z.literal('malformed_request') }).loose();
const CORS_REFUSED = z.object({ code: z.literal('origin_not_allowed') }).loose();
const HOST_REFUSED = z.object({ code: z.literal('host_not_allowed') }).loose();
const AUTH_REQUIRED = z.object({ code: z.literal('AUTH_REQUIRED') }).loose();
const OUTSIDE_BOUNDARY = problemBody('outside_boundary', {
  detail: 'This chat is outside the allowed directory.',
});
/** What a chat that never ran out of usage answers a continue, a wait or a cancel. */
const NO_LIMIT = problemBody('conflict', {
  detail: 'This chat has not run out of usage, so there is nothing to continue.',
});
/** A queued message id this queue does not hold. */
const NOT_QUEUED = problemBody('queued_message_not_found', {
  detail: 'That message isn’t waiting anymore.',
});
/** The 202 every accepted message answers with. */
const ACCEPTED = z
  .object({
    sessionId: z.string().uuid(),
    messageId: z.string().uuid(),
    outcome: z.object({ messageId: z.string().uuid(), requested: z.string(), applied: z.string() }),
    queuePosition: z.number().int(),
  })
  .strict();
/** One session as the list and `GET /:id` carry it: every one names its runtime. */
const SESSION = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    runtime: z.literal('test-mode'),
    permissionMode: z.string(),
  })
  .loose();
/** The headers every session stream answers with, whoever asks. */
const STREAM_HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
  'x-content-type-options': 'nosniff',
  'transfer-encoding': 'chunked',
  'access-control-allow-credentials': 'true',
  vary: 'Origin',
} as const;
/** The SSE keepalive interval (`SSE.HEARTBEAT_INTERVAL_MS`), and a margin past it. */
const HEARTBEAT_WAIT_MS = 15_000 + 5_000;

/** A session nobody started, one per case that could leave state behind. */
const fresh = (): string => randomUUID();
const UNKNOWN = fresh();

/** A multipart body, for the recording upload. */
const BOUNDARY = 'contract-boundary';
const MULTIPART = { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` };
function part(name: string, value: string, filename?: string): string {
  const disposition = `form-data; name="${name}"${filename ? `; filename="${filename}"` : ''}`;
  const type = filename ? '\r\nContent-Type: image/gif' : '';
  return `--${BOUNDARY}\r\nContent-Disposition: ${disposition}${type}\r\n\r\n${value}\r\n`;
}
const multipart = (...parts: string[]): string => `${parts.join('')}--${BOUNDARY}--\r\n`;

contractSuite('the session routes, login off, nothing started', [
  // ---- the list and the reads that need no session --------------------------
  {
    name: 'GET /api/sessions lists across runtimes, empty here',
    path: S,
    expect: { status: 200, headers: JSON_TYPE, body: { sessions: [], nextCursor: null } },
  },
  {
    name: 'GET /api/sessions with a limit that is not a number is a 400 with the details',
    path: `${S}?limit=abc`,
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: validationProblemBody({
        formErrors: [],
        fieldErrors: { limit: ['Invalid input: expected number, received NaN'] },
      }),
    },
  },
  {
    name: 'GET /api/sessions naming a runtime that is not registered is a 400',
    path: `${S}?runtime=nope`,
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('invalid_request', { detail: 'Unknown runtime: nope' }),
    },
  },
  {
    name: 'GET /api/sessions in a folder outside the boundary is a 403',
    path: `${S}?cwd=${encodeURIComponent('/etc')}`,
    expect: { status: 403, headers: PROBLEM_TYPE, body: OUTSIDE_BOUNDARY },
  },
  {
    name: 'GET /api/sessions/recent across every agent',
    path: `${S}/recent`,
    expect: {
      status: 200,
      headers: JSON_TYPE,
      body: { sessions: [], nextCursor: null, agentActivity: {}, warnings: [] },
    },
  },
  {
    name: 'GET /api/sessions/recent with a bad limit is a 400',
    path: `${S}/recent?limit=abc`,
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      schema: z.object({ code: z.literal('invalid_request'), issues: z.unknown() }).loose(),
    },
  },
  {
    name: 'GET /api/sessions/daily-counts counts a week by default',
    path: `${S}/daily-counts`,
    expect: {
      status: 200,
      headers: JSON_TYPE,
      body: { days: 7, dailyCounts: [0, 0, 0, 0, 0, 0, 0], warnings: [] },
    },
  },
  {
    name: 'GET /api/sessions/daily-counts with a bad day count is a 400',
    path: `${S}/daily-counts?days=abc`,
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      schema: z.object({ code: z.literal('invalid_request'), issues: z.unknown() }).loose(),
    },
  },
  {
    name: 'GET /api/sessions/pending-interactions, nothing waiting',
    path: `${S}/pending-interactions`,
    expect: { status: 200, headers: JSON_TYPE, body: { interactions: [] } },
  },
  {
    name: 'GET /api/sessions/pending-interactions to an agent is an empty list, never a 403',
    path: `${S}/pending-interactions`,
    headers: AGENT,
    expect: { status: 200, headers: JSON_TYPE, body: { interactions: [] } },
  },

  // ---- one session's reads ----------------------------------------------------
  {
    name: 'GET /api/sessions/:id with an id that is not one is a 400',
    path: `${S}/not-a-uuid`,
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },
  {
    name: 'GET /api/sessions/:id nobody started is a 404',
    path: `${S}/${UNKNOWN}`,
    // On the mount (DOR-4978): its refusal repeats the title as its detail.
    expect: { status: 404, headers: PROBLEM_TYPE, body: MOUNT_SESSION_NOT_FOUND },
  },
  {
    name: 'GET /api/sessions/:id/runtime-type infers the owner, writing nothing',
    path: `${S}/${UNKNOWN}/runtime-type`,
    expect: { status: 200, headers: JSON_TYPE, body: { runtime: 'test-mode' } },
  },
  {
    name: 'GET /api/sessions/:id/runtime-type with a bad id is a 400',
    path: `${S}/nope/runtime-type`,
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },
  {
    name: 'GET /api/sessions/:id/settings with nothing stored is null',
    path: `${S}/${UNKNOWN}/settings`,
    expect: { status: 200, headers: JSON_TYPE, body: { settings: null } },
  },
  {
    name: 'GET /api/sessions/:id/settings with a bad id is a 400',
    path: `${S}/nope/settings`,
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },
  {
    name: 'GET /api/sessions/:id/tasks of a session nobody started has none',
    path: `${S}/${UNKNOWN}/tasks`,
    expect: { status: 200, headers: JSON_TYPE, body: { tasks: [] } },
  },
  {
    name: 'GET /api/sessions/:id/tasks in a folder outside the boundary is a 403',
    path: `${S}/${UNKNOWN}/tasks?cwd=${encodeURIComponent('/etc')}`,
    expect: { status: 403, headers: PROBLEM_TYPE, body: OUTSIDE_BOUNDARY },
  },
  {
    // The runtime knows each chat's folder, as Claude Code does (DOR-5035), so an id it never
    // ran has no folder to read from, and the caller is told to name one.
    name: 'GET /api/sessions/:id/messages of a session nobody started asks for its folder',
    path: `${S}/${UNKNOWN}/messages`,
    expect: { status: 404, headers: PROBLEM_TYPE, body: SESSION_CWD_REQUIRED },
  },
  {
    name: 'GET /api/sessions/:id/messages of a session nobody started, with its folder, is empty',
    path: `${S}/${UNKNOWN}/messages?cwd=${encodeURIComponent(WORK)}`,
    expect: { status: 200, headers: JSON_TYPE, body: { messages: [] } },
  },
  {
    name: 'GET /api/sessions/:id/messages in a folder outside the boundary is a 403',
    path: `${S}/${UNKNOWN}/messages?cwd=${encodeURIComponent('/etc')}`,
    expect: { status: 403, headers: PROBLEM_TYPE, body: OUTSIDE_BOUNDARY },
  },
  {
    name: 'GET /api/sessions/:id/chat-messages: nothing sent, nothing stopped',
    path: `${S}/${UNKNOWN}/chat-messages`,
    expect: { status: 200, headers: JSON_TYPE, body: { sent: [], stops: [] } },
  },
  {
    name: 'GET /api/sessions/:id/limit-history of a session this server does not know is a 404',
    path: `${S}/${UNKNOWN}/limit-history`,
    // The mount's refusal repeats the title as its detail (DOR-4978).
    expect: { status: 404, headers: PROBLEM_TYPE, body: MOUNT_SESSION_NOT_FOUND },
  },
  {
    name: 'GET /api/sessions/:id/attachments/:file nobody wrote is a 404',
    path: `${S}/${UNKNOWN}/attachments/abc.png`,
    expect: {
      status: 404,
      headers: PROBLEM_TYPE,
      body: problemBody('not_found', { detail: 'No such image.' }),
    },
  },
  {
    name: 'GET under a session on a path no route has is the /api 404',
    path: `${S}/${UNKNOWN}/nonexistent`,
    expect: { status: 404, headers: PROBLEM_TYPE, body: NOT_FOUND },
  },
  {
    name: 'DELETE /api/sessions/:id does not exist',
    method: 'DELETE',
    path: `${S}/${UNKNOWN}`,
    expect: { status: 404, headers: PROBLEM_TYPE, body: NOT_FOUND },
  },

  // ---- rename and settings ----------------------------------------------------
  {
    name: 'PATCH /api/sessions/:id with a body it cannot read is a 400',
    method: 'PATCH',
    path: `${S}/${UNKNOWN}`,
    body: { title: 5 },
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  },
  {
    name: 'PATCH /api/sessions/:id with a bad id is a 400',
    method: 'PATCH',
    path: `${S}/nope`,
    body: { title: 'x' },
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },
  {
    name: 'PATCH /api/sessions/:id naming a mode the runtime does not declare is a 400',
    method: 'PATCH',
    path: `${S}/${fresh()}`,
    body: { permissionMode: 'no-such-mode' },
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      schema: z.object({ code: z.literal('invalid_request'), detail: z.string() }).loose(),
    },
  },
  {
    name: 'PATCH /api/sessions/:id in a folder outside the boundary is a 403',
    method: 'PATCH',
    path: `${S}/${fresh()}?cwd=${encodeURIComponent('/etc')}`,
    body: { title: 'x' },
    expect: { status: 403, headers: PROBLEM_TYPE, body: OUTSIDE_BOUNDARY },
  },

  // ---- fork, plugins ---------------------------------------------------------
  {
    name: 'POST /api/sessions/:id/fork with a body it cannot read is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/fork`,
    body: { upToMessageId: 5 },
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  },
  {
    name: 'POST /api/sessions/:id/fork of a session nobody started is a 404',
    method: 'POST',
    path: `${S}/${UNKNOWN}/fork`,
    body: {},
    expect: {
      status: 404,
      headers: PROBLEM_TYPE,
      body: problemBody('session_not_found', { detail: 'Nothing was forked.' }),
    },
  },
  {
    name: 'POST /api/sessions/:id/fork in a folder outside the boundary is a 403',
    method: 'POST',
    path: `${S}/${UNKNOWN}/fork?cwd=${encodeURIComponent('/etc')}`,
    body: {},
    expect: { status: 403, headers: PROBLEM_TYPE, body: OUTSIDE_BOUNDARY },
  },
  {
    name: 'POST /api/sessions/:id/reload-plugins with nothing running is a 409',
    method: 'POST',
    path: `${S}/${UNKNOWN}/reload-plugins`,
    expect: {
      status: 409,
      headers: PROBLEM_TYPE,
      body: problemBody('conflict', { detail: 'Send a message first, then reload plugins.' }),
    },
  },

  // ---- the message trigger ---------------------------------------------------
  {
    name: 'POST /api/sessions/:id/messages with no body is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/messages`,
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  },
  {
    name: 'POST /api/sessions/:id/messages with an empty message is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/messages`,
    body: { content: '' },
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  },
  {
    name: 'POST /api/sessions/:id/messages with a bad id is a 400',
    method: 'POST',
    path: `${S}/nope/messages`,
    body: { content: 'hi' },
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },
  {
    name: 'POST /api/sessions/:id/messages to an id nobody started, without create, is a 404',
    method: 'POST',
    path: `${S}/${fresh()}/messages`,
    body: { content: 'hi' },
    expect: {
      status: 404,
      headers: PROBLEM_TYPE,
      body: problemBody('session_not_found', {
        detail: 'No session has this id. To start a new one, send create: true.',
      }),
    },
  },
  {
    name: 'POST /api/sessions/:id/messages with malformed JSON is the error handler’s answer',
    method: 'POST',
    path: `${S}/${UNKNOWN}/messages`,
    headers: { 'content-type': 'application/json' },
    body: '{',
    expect: { status: 400, headers: PROBLEM_TYPE, schema: MALFORMED_JSON },
  },
  {
    name: 'POST /api/sessions/:id/messages over the body limit is a 413',
    method: 'POST',
    path: `${S}/${UNKNOWN}/messages`,
    body: { content: 'x'.repeat(1_100_000) },
    expect: {
      status: 413,
      headers: PROBLEM_TYPE,
      body: problemBody('request_too_large', {
        detail: 'That is too large to send in one request.',
      }),
    },
  },
  {
    name: 'POST /api/sessions/:id/opened answers 204 and nothing else',
    method: 'POST',
    path: `${S}/${UNKNOWN}/opened`,
    expect: { status: 204, body: '' },
  },
  {
    name: 'POST /api/sessions/:id/opened with a bad id is a 400',
    method: 'POST',
    path: `${S}/nope/opened`,
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },

  // ---- the queue -------------------------------------------------------------
  {
    name: 'GET /api/sessions/:id/queue, nothing waiting',
    path: `${S}/${UNKNOWN}/queue`,
    expect: { status: 200, headers: JSON_TYPE, body: { queue: [] } },
  },
  {
    name: 'PATCH /api/sessions/:id/queue/:messageId with a body it cannot read is a 400',
    method: 'PATCH',
    path: `${S}/${UNKNOWN}/queue/m1`,
    body: { content: 5 },
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  },
  {
    name: 'PATCH /api/sessions/:id/queue/:messageId nobody queued is a 404',
    method: 'PATCH',
    path: `${S}/${UNKNOWN}/queue/m1`,
    body: { content: 'x' },
    expect: { status: 404, headers: PROBLEM_TYPE, body: NOT_QUEUED },
  },
  {
    name: 'DELETE /api/sessions/:id/queue/:messageId nobody queued is a 404',
    method: 'DELETE',
    path: `${S}/${UNKNOWN}/queue/m1`,
    expect: { status: 404, headers: PROBLEM_TYPE, body: NOT_QUEUED },
  },

  // ---- answering a prompt ----------------------------------------------------
  ...(
    ['approve', 'deny', 'approve-batch', 'deny-batch', 'answer', 'elicitation', 'none'] as const
  ).map((kind) => ({
    name: `POST /api/sessions/:id/answers with a ${kind} body it cannot read is a 400`,
    method: 'POST',
    path: `${S}/${UNKNOWN}/answers`,
    body: { kind },
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  })),
  ...(
    [
      [{ kind: 'approve', toolCallId: 't1' }, 'No request is waiting for an answer here.'],
      [
        { kind: 'deny', toolCallId: 't1', reason: '  ' },
        'No request is waiting for an answer here.',
      ],
      [
        { kind: 'answer', toolCallId: 't1', answers: {} },
        'No question is waiting for an answer here.',
      ],
      [
        { kind: 'elicitation', interactionId: 'i1', action: 'decline' },
        'No form is waiting for an answer here.',
      ],
    ] as const
  ).map(([body, detail]) => ({
    name: `POST /api/sessions/:id/answers (${body.kind}) with nothing pending is a 404`,
    method: 'POST',
    path: `${S}/${UNKNOWN}/answers`,
    body,
    expect: { status: 404, headers: PROBLEM_TYPE, body: problemBody('not_found', { detail }) },
  })),
  {
    name: 'POST /api/sessions/:id/answers (approve-batch) reports each call',
    method: 'POST',
    path: `${S}/${UNKNOWN}/answers`,
    body: { kind: 'approve-batch', toolCallIds: ['t1', 't2'] },
    expect: {
      status: 200,
      headers: JSON_TYPE,
      body: {
        results: [
          { toolCallId: 't1', ok: false },
          { toolCallId: 't2', ok: false },
        ],
      },
    },
  },
  {
    name: 'POST /api/sessions/:id/answers (deny-batch) reports each call',
    method: 'POST',
    path: `${S}/${UNKNOWN}/answers`,
    body: { kind: 'deny-batch', toolCallIds: ['t1'] },
    expect: {
      status: 200,
      headers: JSON_TYPE,
      body: { results: [{ toolCallId: 't1', ok: false }] },
    },
  },
  {
    name: 'POST /api/sessions/:id/answers with a bad id is a 400',
    method: 'POST',
    path: `${S}/nope/answers`,
    body: { kind: 'approve', toolCallId: 't1' },
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },

  // ---- widget actions and command intents ------------------------------------
  {
    name: 'POST /api/sessions/:id/ui-action names the first thing wrong with its body',
    method: 'POST',
    path: `${S}/${UNKNOWN}/ui-action`,
    body: {},
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      schema: SCHEMA_REFUSED.and(
        z.object({ detail: z.string().regex(/expected string, received undefined/) }).loose()
      ),
    },
  },
  {
    name: 'POST /api/sessions/:id/ui-action on a session that exists nowhere is a 404',
    method: 'POST',
    path: `${S}/${fresh()}/ui-action`,
    body: { actionId: 'a', widgetId: 'w', toolCallId: 't' },
    expect: { status: 404, headers: PROBLEM_TYPE, body: MOUNT_SESSION_NOT_FOUND },
  },
  {
    name: 'POST /api/sessions/:id/command-intents/:intent that is not one is a 422',
    method: 'POST',
    path: `${S}/${UNKNOWN}/command-intents/bogus`,
    expect: {
      status: 422,
      headers: PROBLEM_TYPE,
      body: problemBody('invalid_request', {
        detail: 'Unknown command intent: bogus',
        status: 422,
      }),
    },
  },
  {
    name: 'POST /api/sessions/:id/command-intents/compact with a body it cannot read is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/command-intents/compact`,
    body: { instructions: 5 },
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      schema: SCHEMA_REFUSED,
    },
  },
  {
    name: 'POST /api/sessions/:id/command-intents/compact on a session that exists nowhere is a 404',
    method: 'POST',
    path: `${S}/${fresh()}/command-intents/compact`,
    expect: { status: 404, headers: PROBLEM_TYPE, body: MOUNT_SESSION_NOT_FOUND },
  },

  // ---- the session canvas ----------------------------------------------------
  {
    name: 'GET /api/sessions/:id/canvas is empty',
    path: `${S}/${UNKNOWN}/canvas`,
    expect: { status: 200, headers: JSON_TYPE, body: { documents: [] } },
  },
  {
    name: 'POST /api/sessions/:id/canvas with a body it cannot read is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/canvas`,
    body: {},
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: validationProblemBody({
        formErrors: [],
        fieldErrors: { content: ['Invalid input: expected object, received undefined'] },
      }),
    },
  },
  {
    name: 'POST /api/sessions/:id/canvas on a session this server does not know is a 404',
    method: 'POST',
    path: `${S}/${fresh()}/canvas`,
    body: { content: { type: 'markdown', title: 'Notes', content: '# Notes' } },
    expect: { status: 404, headers: PROBLEM_TYPE, body: MOUNT_SESSION_NOT_FOUND },
  },
  {
    name: 'GET /api/sessions/:id/canvas/:documentId nobody opened is a 404',
    path: `${S}/${UNKNOWN}/canvas/doc1`,
    expect: { status: 404, headers: PROBLEM_TYPE, body: NO_SUCH_DOCUMENT },
  },
  {
    name: 'PATCH /api/sessions/:id/canvas/:documentId nobody opened is a 404',
    method: 'PATCH',
    path: `${S}/${UNKNOWN}/canvas/doc1`,
    body: {},
    expect: { status: 404, headers: PROBLEM_TYPE, body: NO_SUCH_DOCUMENT },
  },
  {
    name: 'DELETE /api/sessions/:id/canvas/:documentId nobody opened is a 404',
    method: 'DELETE',
    path: `${S}/${UNKNOWN}/canvas/doc1`,
    expect: { status: 404, headers: PROBLEM_TYPE, body: NO_SUCH_DOCUMENT },
  },
  {
    name: 'POST /api/sessions/:id/canvas/:documentId/editing nobody opened is a 404',
    method: 'POST',
    path: `${S}/${UNKNOWN}/canvas/doc1/editing`,
    body: { editing: true },
    expect: { status: 404, headers: PROBLEM_TYPE, body: NO_SUCH_DOCUMENT },
  },
  {
    name: 'GET /api/sessions/:id/canvas with a bad id is a 400',
    path: `${S}/nope/canvas`,
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },

  // ---- continuing on another account -----------------------------------------
  {
    name: 'GET /api/sessions/:id/continue-options on a session that never ran out is a 409',
    path: `${S}/${UNKNOWN}/continue-options`,
    expect: {
      status: 409,
      headers: PROBLEM_TYPE,
      body: NO_LIMIT,
    },
  },
  {
    name: 'POST /api/sessions/:id/continue with a body it cannot read is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/continue`,
    body: { account: 5 },
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  },
  {
    name: 'POST /api/sessions/:id/continue naming nothing to continue on is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/continue`,
    body: {},
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('invalid_request', {
        detail: 'Choose an account or a model to continue on.',
      }),
    },
  },
  {
    name: 'DELETE /api/sessions/:id/continue on a session that never ran out is a 409',
    method: 'DELETE',
    path: `${S}/${UNKNOWN}/continue`,
    expect: {
      status: 409,
      headers: PROBLEM_TYPE,
      body: NO_LIMIT,
    },
  },
  {
    name: 'POST /api/sessions/:id/wait on a session that never ran out is a 409',
    method: 'POST',
    path: `${S}/${UNKNOWN}/wait`,
    body: {},
    expect: {
      status: 409,
      headers: PROBLEM_TYPE,
      body: NO_LIMIT,
    },
  },
  {
    name: 'GET /api/sessions/:id/continue-options with a bad id is a 400',
    path: `${S}/nope/continue-options`,
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },

  // ---- the DevTools sinks and the recording upload ---------------------------
  {
    name: 'POST /api/sessions/:id/devtools/ingest with a batch it cannot read is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/ingest`,
    body: {},
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      schema: SCHEMA_REFUSED,
    },
  },
  {
    name: 'POST /api/sessions/:id/devtools/action with a result it cannot read is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/action`,
    body: {},
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      schema: SCHEMA_REFUSED,
    },
  },
  {
    name: 'POST /api/sessions/:id/devtools/recording that is not multipart is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/recording`,
    body: {},
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  },
  {
    name: 'POST /api/sessions/:id/devtools/recording nobody is waiting for is a 404',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/recording`,
    headers: MULTIPART,
    body: multipart(
      part('requestId', 'r1'),
      part('recording', 'GIF89a', 'a.gif'),
      part('frames', '3'),
      part('durationMs', '100')
    ),
    expect: {
      status: 404,
      headers: PROBLEM_TYPE,
      body: problemBody('not_found', { detail: 'No recording is waiting for that upload.' }),
    },
  },
  {
    name: 'POST /api/sessions/:id/devtools/recording with a file in another field is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/recording`,
    headers: MULTIPART,
    body: multipart(part('other', 'x', 'a.gif')),
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('malformed_request', { detail: 'Unexpected file field' }),
    },
  },
  {
    name: 'POST /api/sessions/:id/devtools/recording with two recordings is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/recording`,
    headers: MULTIPART,
    body: multipart(part('recording', 'x', 'a.gif'), part('recording', 'y', 'b.gif')),
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('malformed_request', { detail: 'Unexpected file field' }),
    },
  },
  {
    name: 'POST /api/sessions/:id/devtools/recording with too many fields is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/recording`,
    headers: MULTIPART,
    body: multipart(...Array.from({ length: 8 }, (_, i) => part(`f${i}`, 'x'))),
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('malformed_request', { detail: 'Too many fields' }),
    },
  },
  {
    name: 'POST /api/sessions/:id/devtools/recording with a field over its size is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/recording`,
    headers: MULTIPART,
    body: multipart(part('requestId', 'x'.repeat(3000))),
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('malformed_request', { detail: 'Field value too long' }),
    },
  },
  {
    name: 'POST /api/sessions/:id/devtools/recording cut off mid-form is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/recording`,
    headers: MULTIPART,
    body: `--${BOUNDARY}\r\nbroken`,
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('malformed_request', {
        detail: 'That upload couldn’t be read. Send it again as one complete form.',
      }),
    },
  },
  {
    name: 'POST /api/sessions/:id/devtools/recording with no boundary is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/devtools/recording`,
    headers: { 'content-type': 'multipart/form-data' },
    body: 'abc',
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('malformed_request', {
        detail: 'That upload couldn’t be read. Send it again as one complete form.',
      }),
    },
  },

  // ---- MCP App resources -----------------------------------------------------
  {
    name: 'POST /api/sessions/:id/mcp-app/resource with a body it cannot read is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/mcp-app/resource`,
    body: {},
    expect: { status: 400, headers: PROBLEM_TYPE, schema: SCHEMA_REFUSED },
  },
  {
    name: 'POST /api/sessions/:id/mcp-app/resource outside the ui:// scheme is a 400',
    method: 'POST',
    path: `${S}/${UNKNOWN}/mcp-app/resource`,
    body: { serverName: 's', uri: 'http://x' },
    expect: {
      status: 400,
      headers: PROBLEM_TYPE,
      body: problemBody('invalid_request', { detail: 'Resource URI must use the ui:// scheme' }),
    },
  },
  {
    name: 'POST /api/sessions/:id/mcp-app/resource on a session not running is a 404',
    method: 'POST',
    path: `${S}/${fresh()}/mcp-app/resource`,
    body: { serverName: 's', uri: 'ui://x' },
    expect: { status: 404, headers: PROBLEM_TYPE, body: MOUNT_SESSION_NOT_FOUND },
  },

  // ---- stopping --------------------------------------------------------------
  {
    name: 'DELETE /api/sessions/:id/tasks/:taskId of a session nobody started is a 404',
    method: 'DELETE',
    path: `${S}/${fresh()}/tasks/t1`,
    // On the mount (DOR-4978): its refusals repeat the title as their detail.
    expect: { status: 404, headers: PROBLEM_TYPE, body: MOUNT_SESSION_NOT_FOUND },
  },
  {
    name: 'POST /api/sessions/:id/process/switch with no agent running switches nothing',
    method: 'POST',
    path: `${S}/${UNKNOWN}/process/switch`,
    expect: { status: 200, headers: JSON_TYPE, body: { switched: false } },
  },
  {
    name: 'POST /api/sessions/:id/interrupt with no turn running says so',
    method: 'POST',
    path: `${S}/${UNKNOWN}/interrupt`,
    expect: {
      status: 200,
      headers: JSON_TYPE,
      body: {
        receipt: { outcome: 'not-running', reason: 'no-open-turn', runtime: 'test-mode' },
        cancelledQueued: [],
      },
    },
  },
  {
    name: 'POST /api/sessions/:id/interrupt with a bad id is a 400',
    method: 'POST',
    path: `${S}/nope/interrupt`,
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },

  // ---- the stream's refusals -------------------------------------------------
  {
    name: 'GET /api/sessions/:id/events with a bad id is a 400',
    path: `${S}/nope/events`,
    expect: { status: 400, headers: PROBLEM_TYPE, body: BAD_CHAT_ID },
  },
  {
    name: 'GET /api/sessions/:id/events in a folder outside the boundary is a 403',
    path: `${S}/${UNKNOWN}/events?cwd=${encodeURIComponent('/etc')}`,
    expect: { status: 403, headers: PROBLEM_TYPE, body: OUTSIDE_BOUNDARY },
  },

  // ---- the chain -------------------------------------------------------------
  {
    name: 'GET /api/sessions at a foreign host is refused by the host guard',
    path: S,
    headers: { host: 'evil.example' },
    expect: { status: 403, schema: HOST_REFUSED },
  },
  {
    name: 'POST /api/sessions/:id/messages at a foreign host is refused by the host guard',
    method: 'POST',
    path: `${S}/${UNKNOWN}/messages`,
    headers: { host: 'evil.example' },
    body: { content: 'hi' },
    expect: { status: 403, schema: HOST_REFUSED },
  },
  {
    name: 'GET /api/sessions from a wrong browser origin is refused by CORS',
    path: S,
    headers: { origin: 'https://evil.example' },
    expect: { status: 403, schema: CORS_REFUSED },
  },
  {
    name: 'GET /api/sessions from the server’s own origin carries the CORS answer',
    path: S,
    headers: { origin: SERVER_ORIGIN },
    expect: {
      status: 200,
      headers: {
        'access-control-allow-origin': SERVER_ORIGIN,
        'access-control-allow-credentials': 'true',
        vary: 'Origin',
        'x-content-type-options': 'nosniff',
      },
      body: { sessions: [], nextCursor: null },
    },
  },
]);

/** An open stream, read as it arrives. */
interface OpenStream {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  /** Everything the server has sent so far. */
  text(): string;
  /** Resolves once the text so far satisfies `until`; fails after `timeoutMs`. */
  waitFor(until: (text: string) => boolean, timeoutMs?: number): Promise<string>;
  /** Leave, as a client closing its tab does. */
  close(): void;
}

/**
 * Open a stream and hand it back once the head arrived. Unlike a plain request
 * it never waits for the end, which a healthy stream never sends.
 */
function openStream(
  server: ComposedServer | undefined,
  url: string,
  headers: Record<string, string> = {}
): Promise<OpenStream> {
  return new Promise((resolve, reject) => {
    const req = http.get(new URL(url, server!.baseUrl), { headers, agent: false }, (res) => {
      let text = '';
      let ended = false;
      const waiters = new Set<() => void>();
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
        for (const wake of waiters) wake();
      });
      res.on('end', () => {
        ended = true;
        for (const wake of waiters) wake();
      });
      res.on('error', () => undefined);
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        text: () => text,
        close: () => req.destroy(),
        waitFor: (until, timeoutMs = 10_000) =>
          new Promise((done, fail) => {
            const check = (): void => {
              if (until(text)) {
                waiters.delete(check);
                clearTimeout(timer);
                done(text);
              } else if (ended) {
                waiters.delete(check);
                clearTimeout(timer);
                fail(new Error(`The stream ended before it was satisfied:\n${text}`));
              }
            };
            const timer = setTimeout(() => {
              waiters.delete(check);
              fail(new Error(`Not satisfied in ${timeoutMs} ms; the stream sent:\n${text}`));
            }, timeoutMs);
            waiters.add(check);
            check();
          }),
      });
    });
    req.on('error', (error) => {
      if (!req.destroyed) reject(error);
    });
  });
}

/** One SSE frame as it went over the wire. */
interface Frame {
  id: string | undefined;
  event: string;
  data: Record<string, unknown>;
}

/** The complete frames in some stream text, comments skipped. */
function framesOf(text: string): Frame[] {
  const frames: Frame[] = [];
  for (const block of text.split('\n\n').slice(0, -1)) {
    const lines = block.split('\n').filter((line) => !line.startsWith(':'));
    if (lines.length === 0) continue;
    const field = (name: string): string | undefined =>
      lines.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
    frames.push({
      id: field('id'),
      event: field('event') ?? '',
      data: JSON.parse(field('data') ?? 'null') as Record<string, unknown>,
    });
  }
  return frames;
}

/** The seq an `id:` line ends with. */
function seqOf(id: string | undefined): number {
  const match = /-(\d+)$/.exec(id ?? '');
  if (!match) throw new Error(`not a frame id: ${id}`);
  return Number(match[1]);
}

/** Every live frame's seq, checked to be one more than the last, from `first`. */
function expectGapFree(frames: Frame[], first: number): void {
  expect(frames.length).toBeGreaterThan(0);
  frames.forEach((frame, index) => {
    expect(frame.id, `frame ${index} (${frame.event}) has an id`).toMatch(
      /^[0-9a-f-]{36}-\d+-g\d+-\d+$/
    );
    expect(seqOf(frame.id), `frame ${index} (${frame.event})`).toBe(first + index);
    expect(frame.data.seq).toBe(first + index);
  });
}

/** One answer from the server. */
interface Answer {
  status: number;
  json: Record<string, unknown>;
  headers: Headers;
}

/** Send one request to the server. */
async function call(
  server: ComposedServer | undefined,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<Answer> {
  const res = await fetch(new URL(url, server!.baseUrl), {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return {
    status: res.status,
    json: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    headers: res.headers,
  };
}

/** Send one setup request, failing loudly when the server refuses it. */
async function setup(
  server: ComposedServer | undefined,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
  confirmationPassword?: string
): Promise<Answer> {
  let answer = await call(server, method, url, body, headers);
  if (confirmationPassword)
    answer = await confirmSetupAnswer(server!.baseUrl, answer, confirmationPassword, headers);
  if (answer.status >= 300) {
    throw new Error(`${method} ${url} answered ${answer.status}: ${JSON.stringify(answer.json)}`);
  }
  return answer;
}

/** Poll a session until its lifecycle is `lifecycle`. */
async function until(
  server: ComposedServer | undefined,
  sessionId: string,
  lifecycle: string,
  headers: Record<string, string> = {}
): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const { json } = await call(
      server,
      'GET',
      `${S}/${sessionId}?cwd=${encodeURIComponent(WORK)}`,
      undefined,
      headers
    );
    const status = json.status as { lifecycle?: string } | undefined;
    if (status?.lifecycle === lifecycle) return;
    if (Date.now() > deadline)
      throw new Error(`${sessionId} never became ${lifecycle}: ${JSON.stringify(json)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Start a chat under a new id, on a scenario, and return its id. */
async function startChat(
  server: ComposedServer | undefined,
  options: { scenario?: string; headers?: Record<string, string>; content?: string } = {}
): Promise<string> {
  const sessionId = randomUUID();
  if (options.scenario) {
    await setup(server, 'POST', '/api/test/scenario', { name: options.scenario, sessionId });
  }
  const answer = await setup(
    server,
    'POST',
    `${S}/${sessionId}/messages`,
    { content: options.content ?? 'hello', create: true, cwd: WORK },
    options.headers
  );
  expect(answer.status).toBe(202);
  return sessionId;
}

/** Sign up the owner and sign in; the cookie. */
async function ownerCookie(server: ComposedServer | undefined): Promise<Record<string, string>> {
  const owner = {
    email: `owner-${randomUUID().slice(0, 8)}@dork.test`,
    password: 'a-long-password-1',
  };
  const origin = { origin: server!.baseUrl };
  await setup(server, 'POST', '/api/auth/sign-up/email', { ...owner, name: 'Owner' }, origin);
  const signedIn = await setup(server, 'POST', '/api/auth/sign-in/email', owner, origin);
  return {
    cookie: signedIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0]!)
      .join('; '),
  };
}

describe('contract: the session routes, driven by hand (login off)', { timeout: 60_000 }, () => {
  let server: ComposedServer | undefined;
  const open: OpenStream[] = [];

  beforeAll(async () => {
    server = await bootComposedServer();
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    for (const stream of open) stream.close();
    await server?.close();
  }, 30_000);

  /** Open a stream this suite closes when it ends. */
  async function held(url: string, headers?: Record<string, string>): Promise<OpenStream> {
    const stream = await openStream(server, url, headers);
    open.push(stream);
    return stream;
  }

  it('starts a chat with a 202, then lists, reads and renames it, tagged with its runtime', async () => {
    const sessionId = randomUUID();
    const started = await call(server, 'POST', `${S}/${sessionId}/messages`, {
      content: 'hello',
      create: true,
      cwd: WORK,
    });
    expect(started.status).toBe(202);
    expect(started.headers.get('content-type')).toMatch(/^application\/json\b/);
    const accepted = ACCEPTED.parse(started.json);
    expect(accepted.sessionId).toBe(sessionId);
    expect(accepted.outcome.messageId).toBe(accepted.messageId);
    await until(server, sessionId, 'idle');

    const list = await call(server, 'GET', `${S}?cwd=${encodeURIComponent(WORK)}`);
    expect(list.status).toBe(200);
    const listed = z
      .object({ sessions: z.array(SESSION), nextCursor: z.string().nullable() })
      .strict()
      .parse(list.json);
    expect(listed.sessions.map((s) => s.id)).toContain(sessionId);
    const filtered = await call(
      server,
      'GET',
      `${S}?cwd=${encodeURIComponent(WORK)}&runtime=test-mode&limit=1`
    );
    expect(filtered.status).toBe(200);
    expect((filtered.json.sessions as unknown[]).length).toBe(1);

    const one = await call(server, 'GET', `${S}/${sessionId}`);
    expect(one.status).toBe(200);
    expect(SESSION.parse(one.json)).toMatchObject({ id: sessionId, title: 'Hello', cwd: WORK });
    expect(one.json.status).toEqual({ lifecycle: 'idle', limit: null });

    const messages = await call(server, 'GET', `${S}/${sessionId}/messages`);
    expect(messages.status).toBe(200);
    // A log-backed history row is named by its turn's `turn_start` seq, and the
    // run record's `run_update` for the accepted message takes a seq before it.
    expect(messages.json).toEqual({
      messages: [
        { id: 'user-4', role: 'user', content: 'hello', timestamp: expect.any(String) },
        {
          id: 'assistant-4',
          role: 'assistant',
          content: 'Echo: hello',
          timestamp: expect.any(String),
        },
      ],
    });

    const renamed = await call(
      server,
      'PATCH',
      `${S}/${sessionId}?cwd=${encodeURIComponent(WORK)}`,
      {
        title: 'Renamed',
      }
    );
    expect(renamed.status).toBe(200);
    expect(SESSION.parse(renamed.json)).toMatchObject({ id: sessionId, title: 'Renamed' });
    expect(renamed.json.runtimeUnbound).toBeUndefined();
    expect((await call(server, 'GET', `${S}/${sessionId}`)).json.title).toBe('Renamed');

    expect(await call(server, 'GET', `${S}/${sessionId}/runtime-type`)).toMatchObject({
      status: 200,
      json: { runtime: 'test-mode' },
    });
    expect(await call(server, 'GET', `${S}/${sessionId}/settings`)).toMatchObject({
      status: 200,
      json: { settings: {} },
    });
    expect(await call(server, 'GET', `${S}/${sessionId}/tasks`)).toMatchObject({
      status: 200,
      json: { tasks: [] },
    });
    expect(await call(server, 'GET', `${S}/${sessionId}/chat-messages`)).toMatchObject({
      status: 200,
      json: { sent: [], stops: [] },
    });
  });

  it('says a rename is a guess on a session no turn ever bound', async () => {
    const sessionId = randomUUID();
    const renamed = await call(
      server,
      'PATCH',
      `${S}/${sessionId}?cwd=${encodeURIComponent(WORK)}`,
      {
        title: 'Draft',
      }
    );
    expect(renamed.status).toBe(200);
    expect(renamed.json).toMatchObject({
      id: sessionId,
      title: 'Draft',
      runtime: 'test-mode',
      runtimeUnbound: true,
    });
  });

  it('keeps a person’s chat from an agent, and lets an agent read its own', async () => {
    const person = await startChat(server);
    await until(server, person, 'idle');
    const agents = await startChat(server, { headers: AGENT, content: 'agent work' });
    await until(server, agents, 'idle', AGENT);

    for (const url of [
      `${S}/${person}`,
      `${S}/${person}/messages`,
      `${S}/${person}/tasks`,
      `${S}/${person}/canvas`,
      `${S}/${person}/limit-history`,
      `${S}/${person}/chat-messages`,
    ]) {
      const answer = await call(server, 'GET', url, undefined, AGENT);
      expect(answer.status, url).toBe(404);
      // The ones the mount serves repeat the title as their detail (DOR-4978).
      const mounted = /(limit-history|chat-messages)$/.test(url) || url === `${S}/${person}`;
      expect(answer.json, url).toEqual(mounted ? MOUNT_SESSION_NOT_FOUND : SESSION_NOT_FOUND);
    }
    for (const route of ['answers', 'opened']) {
      const body = { toolCallId: 't' };
      const answer = await call(server, 'POST', `${S}/${person}/${route}`, body, AGENT);
      // Answering is a person's alone: refused before the chat is looked up.
      const refused = { code: 'person_only', status: 403 };
      expect(answer.json, route).toMatchObject(
        route === 'answers' ? refused : MOUNT_SESSION_NOT_FOUND
      );
    }
    // A message to a person's chat is refused like a read; starting a new one is not.
    const intoPerson = await call(
      server,
      'POST',
      `${S}/${person}/messages`,
      { content: 'hi' },
      AGENT
    );
    expect(intoPerson).toMatchObject({ status: 404, json: SESSION_NOT_FOUND });
    // A path no route has is the /api 404, for the agent as for anyone.
    expect(await call(server, 'GET', `${S}/${person}/nonexistent`, undefined, AGENT)).toMatchObject(
      {
        status: 404,
        json: NOT_FOUND,
      }
    );

    const listed = await call(
      server,
      'GET',
      `${S}?cwd=${encodeURIComponent(WORK)}`,
      undefined,
      AGENT
    );
    const ids = (listed.json.sessions as { id: string }[]).map((s) => s.id);
    expect(ids).toContain(agents);
    expect(ids).not.toContain(person);
    const ownersList = await call(server, 'GET', `${S}?cwd=${encodeURIComponent(WORK)}`);
    expect((ownersList.json.sessions as { id: string }[]).map((s) => s.id)).toEqual(
      expect.arrayContaining([person, agents])
    );

    const own = await call(server, 'GET', `${S}/${agents}`, undefined, AGENT);
    expect(own.status).toBe(200);
    expect(own.json.id).toBe(agents);

    // What only the owner may do is refused before the chat is looked at (DOR-4978).
    for (const chat of [agents, person]) {
      expect(
        await call(server, 'POST', `${S}/${chat}/process/switch`, undefined, AGENT)
      ).toMatchObject({
        status: 403,
        json: { detail: 'Only you can switch now, from the DorkOS app.', code: 'person_only' },
      });
    }
    expect(
      await call(
        server,
        'POST',
        `${S}/${agents}/messages`,
        { content: 'x', account: 'dorkos-credits' },
        AGENT
      )
    ).toMatchObject({
      status: 403,
      json: {
        detail: 'Only you can run a chat on your DorkOS credits, from the DorkOS app.',
        code: 'person_only',
      },
    });
    // Where a chat could continue is a person's own read on the mount (Security R2): an
    // unverified agent token is refused before the handler, on its chat and on a person's.
    for (const url of [`${S}/${agents}/continue-options`, `${S}/${person}/continue-options`]) {
      const answer = await call(server, 'GET', url, undefined, AGENT);
      expect(answer.status, url).toBe(403);
      expect(answer.json, url).toMatchObject({ code: 'person_only' });
    }
    const canvas = await call(server, 'GET', `${S}/${agents}/canvas`, undefined, AGENT);
    expect(canvas).toMatchObject({ status: 401, json: { code: 'agent_identity_unverified' } });
  });

  it('answers a prompt for a person, never for an agent', async () => {
    const asked = await startChat(server, { scenario: 'approval-gated' });
    await until(server, asked, 'blocked');

    const pending = await call(server, 'GET', `${S}/pending-interactions`);
    expect(pending.status).toBe(200);
    const row = (pending.json.interactions as Record<string, unknown>[]).find(
      (entry) => entry.sessionId === asked
    );
    expect(row).toMatchObject({
      sessionId: asked,
      cwd: WORK,
      interaction: { id: 'gated-edit-1', type: 'approval', toolName: 'Edit' },
    });
    expect(row).toHaveProperty('project');
    expect(await call(server, 'GET', `${S}/pending-interactions`, undefined, AGENT)).toMatchObject({
      status: 200,
      json: { interactions: [] },
    });

    expect(
      await call(server, 'POST', `${S}/${asked}/answers`, {
        kind: 'approve',
        toolCallId: 'gated-edit-1',
      })
    ).toMatchObject({ status: 200, json: { ok: true } });
    expect(
      await call(server, 'POST', `${S}/${asked}/answers`, {
        kind: 'approve',
        toolCallId: 'gated-edit-1',
      })
    ).toMatchObject({
      status: 409,
      json: { code: 'already_resolved' },
    });

    // An agent's own chat asks too, and the agent still cannot answer it.
    const agents = await startChat(server, { scenario: 'approval-gated', headers: AGENT });
    await until(server, agents, 'blocked', AGENT);
    const refused = {
      detail: 'Approvals are decided by a person in DorkOS, not by an agent',
      code: 'person_only',
    };
    for (const [route, body] of [
      ['approve', { kind: 'approve', toolCallId: 'gated-edit-1' }],
      ['deny', { kind: 'deny', toolCallId: 'gated-edit-1' }],
      ['approve-batch', { kind: 'approve-batch', toolCallIds: ['gated-edit-1'] }],
      ['deny-batch', { kind: 'deny-batch', toolCallIds: ['gated-edit-1'] }],
      ['answer', { kind: 'answer', toolCallId: 'gated-edit-1', answers: {} }],
      ['elicitation', { kind: 'elicitation', interactionId: 'gated-edit-1', action: 'decline' }],
    ] as const) {
      expect(
        await call(server, 'POST', `${S}/${agents}/answers`, body, AGENT),
        route
      ).toMatchObject({
        status: 403,
        json: refused,
      });
    }
    expect(
      await call(server, 'POST', `${S}/${agents}/answers`, {
        kind: 'deny',
        toolCallId: 'gated-edit-1',
        reason: 'not now',
      })
    ).toMatchObject({ status: 200, json: { ok: true } });
  });

  it('holds a busy session for the window whose turn it is, and queues the rest', async () => {
    const busy = randomUUID();
    await setup(server, 'POST', '/api/test/scenario', { name: 'long-turn', sessionId: busy });
    const first = await call(
      server,
      'POST',
      `${S}/${busy}/messages`,
      { content: 'work', create: true, cwd: WORK },
      { 'X-Client-Id': 'window-one' }
    );
    expect(first.status).toBe(202);
    await until(server, busy, 'streaming');

    // A widget action is accepted while another window's turn runs: it waits
    // for that turn, briefly, and never as a message in the queue (spec
    // `turns-survive-restarts` §6.3).
    const clicked = await call(
      server,
      'POST',
      `${S}/${busy}/ui-action`,
      { actionId: 'a', widgetId: 'w', toolCallId: 't' },
      { 'X-Client-Id': 'window-two' }
    );
    expect(clicked.status).toBe(202);

    // A message is never refused: it waits its turn.
    const queued = await call(
      server,
      'POST',
      `${S}/${busy}/messages`,
      { content: 'next' },
      { 'X-Client-Id': 'window-two' }
    );
    expect(queued.status).toBe(202);
    const waiting = ACCEPTED.parse(queued.json);
    expect(waiting).toMatchObject({ sessionId: busy, queuePosition: 1 });

    const queue = await call(server, 'GET', `${S}/${busy}/queue`);
    expect(queue.json).toEqual({
      queue: [
        {
          id: waiting.messageId,
          content: 'next',
          disposition: 'queue',
          enqueuedAt: expect.any(Number),
          enqueuedBy: 'window-two',
        },
      ],
    });
    const edited = await call(server, 'PATCH', `${S}/${busy}/queue/${waiting.messageId}`, {
      content: 'next, edited',
    });
    expect(edited.status).toBe(200);
    expect(edited.json).toMatchObject({
      message: { id: waiting.messageId, content: 'next, edited' },
      queue: [{ id: waiting.messageId, content: 'next, edited' }],
    });

    const another = ACCEPTED.parse(
      (await call(server, 'POST', `${S}/${busy}/messages`, { content: 'third' })).json
    );
    expect(another.queuePosition).toBe(2);
    const removed = await call(server, 'DELETE', `${S}/${busy}/queue/${another.messageId}`);
    expect(removed.status).toBe(200);
    expect((removed.json.queue as { id: string }[]).map((m) => m.id)).toEqual([waiting.messageId]);

    // Stop ends the turn and hands back what was waiting.
    const stopped = await call(server, 'POST', `${S}/${busy}/interrupt`);
    expect(stopped.status).toBe(200);
    expect(stopped.json).toEqual({
      receipt: { outcome: 'closed', runtime: 'test-mode' },
      cancelledQueued: [
        expect.objectContaining({
          id: waiting.messageId,
          content: 'next, edited',
          enqueuedBy: 'window-two',
        }),
      ],
    });
    expect((await call(server, 'GET', `${S}/${busy}/queue`)).json).toEqual({ queue: [] });
  });

  it('streams a session: the head, the snapshot first, then live frames with gap-free ids', async () => {
    const sessionId = await startChat(server);
    await until(server, sessionId, 'idle');

    const stream = await held(`${S}/${sessionId}/events`);
    expect(stream.status).toBe(200);
    for (const [name, want] of Object.entries(STREAM_HEADERS))
      expect(stream.headers[name], `header ${name}`).toBe(want);
    expect(stream.headers['content-length']).toBeUndefined();
    expect(stream.headers['access-control-allow-origin']).toBeUndefined();

    // A cold connect leads with the snapshot frame, which carries no id.
    const first = await stream.waitFor((text) => framesOf(text).length >= 1);
    expect(first).toMatch(/^event: snapshot\ndata: \{"messages":/);
    const [snapshot] = framesOf(first);
    expect(snapshot!.id).toBeUndefined();
    expect(Object.keys(snapshot!.data)).toEqual([
      'messages',
      'inProgressTurn',
      'status',
      'pendingInteractions',
      'queuedMessages',
      'canvas',
      'cursor',
      'runs', // Decorated after the runtime's snapshot, beside the canvas (DOR-5212).
      'wakes', // The chat's watches, decorated beside its runs (DOR-3563).
    ]);
    const cursor = snapshot!.data.cursor as number;
    expect(snapshot!.data.messages).toEqual([
      { id: 'user-4', role: 'user', content: 'hello', timestamp: expect.any(String) },
      { id: 'assistant-4', role: 'assistant', content: 'Echo: hello' },
    ]);

    // A live turn arrives as frames, each with its id and the next seq.
    await setup(server, 'POST', `${S}/${sessionId}/messages`, { content: 'second' });
    const live = await stream.waitFor((text) => text.includes('event: turn_end'));
    const liveFrames = framesOf(live).slice(1);
    expectGapFree(liveFrames, cursor + 1);
    // The run record's `run_update` frames ride between the turn's (DOR-5212):
    // one for the accepted message before its `turn_start`, then one per move.
    // How many land before `turn_end` depends on when its settle lands, so the
    // turn's own order is pinned apart from them.
    const events = liveFrames.map((frame) => frame.event);
    expect(events.filter((event) => event !== 'run_update')).toEqual([
      'queue_update',
      'turn_start',
      'queue_update',
      'status_change',
      'text_delta',
      'turn_end',
    ]);
    expect(events.indexOf('run_update')).toBeGreaterThan(-1);
    expect(events.indexOf('run_update')).toBeLessThan(events.indexOf('turn_start'));
    const delta = liveFrames.find((frame) => frame.event === 'text_delta')!;
    expect(live).toContain(
      `\nevent: text_delta\ndata: {"type":"text_delta","text":"Echo: second","seq":${seqOf(delta.id!)}}\n\n`
    );
    const lastId = liveFrames.at(-1)!.id!;
    stream.close();

    // A third turn while nobody is reading, then a resume from the last id seen:
    // no snapshot, and exactly the frames after it, in order.
    await setup(server, 'POST', `${S}/${sessionId}/messages`, { content: 'third' });
    await until(server, sessionId, 'idle');
    const resumed = await held(`${S}/${sessionId}/events`, { 'last-event-id': lastId });
    expect(resumed.status).toBe(200);
    expect(resumed.headers['content-type']).toBe('text/event-stream');
    const replay = await resumed.waitFor((text) => text.includes('event: turn_end'));
    expect(replay).toMatch(/^id: /);
    const replayed = framesOf(replay);
    expect(replayed.map((frame) => frame.event)).not.toContain('snapshot');
    expectGapFree(replayed, seqOf(lastId) + 1);
    expect(replay).toContain('"text":"Echo: third"');
    resumed.close();

    // `?after=` is the same resume for a client that cannot set the header.
    const after = await held(`${S}/${sessionId}/events?after=${cursor}`);
    const fromAfter = framesOf(
      await after.waitFor((text) => text.split('event: turn_end').length > 2)
    );
    expectGapFree(fromAfter.slice(0, 12), cursor + 1);
    after.close();

    // An id from a seq space this stream never served is a cold connect.
    const foreign = await held(`${S}/${sessionId}/events`, {
      'last-event-id': `${sessionId}-1-g99-3`,
    });
    expect(await foreign.waitFor((text) => framesOf(text).length >= 1)).toMatch(
      /^event: snapshot\n/
    );
    foreign.close();
  });

  it('streams a session nobody started yet, so a window can subscribe before it sends', async () => {
    const stream = await held(`${S}/${randomUUID()}/events?cwd=${encodeURIComponent(WORK)}`);
    expect(stream.status).toBe(200);
    const text = await stream.waitFor((sent) => framesOf(sent).length >= 1);
    const [snapshot] = framesOf(text);
    expect(snapshot).toMatchObject({
      event: 'snapshot',
      data: { messages: [], inProgressTurn: null, pendingInteractions: [], queuedMessages: [] },
    });
    stream.close();
  });

  it('answers a credentialed browser on its own origin with the CORS headers', async () => {
    const sessionId = await startChat(server);
    const stream = await held(`${S}/${sessionId}/events`, {
      origin: server!.baseUrl,
      accept: 'text/event-stream',
    });
    expect(stream.headers['access-control-allow-origin']).toBe(server!.baseUrl);
    expect(stream.headers['access-control-allow-credentials']).toBe('true');
    expect(stream.headers['content-type']).toBe('text/event-stream');
    stream.close();
  });

  it('keeps a person’s stream from an agent, and ends an unverified agent’s own at the head', async () => {
    const person = await startChat(server);
    await checkContractCase(server!.baseUrl, {
      name: 'an agent asking for a person’s stream',
      path: `${S}/${person}/events`,
      headers: AGENT,
      expect: { status: 404, headers: PROBLEM_TYPE, body: SESSION_NOT_FOUND },
    });

    // Its own chat is readable, so the stream opens; the document channel then
    // refuses an identity this machine cannot verify, and the stream ends
    // after its head with no frame.
    const agents = await startChat(server, { headers: AGENT });
    const stream = await held(`${S}/${agents}/events`, AGENT);
    expect(stream.status).toBe(200);
    expect(stream.headers['content-type']).toBe('text/event-stream');
    await expect(stream.waitFor(() => false)).rejects.toThrow(/ended before/);
    expect(stream.text()).toBe('');
  });

  it(
    'keeps an idle stream open with a comment line',
    async () => {
      const sessionId = await startChat(server);
      await until(server, sessionId, 'idle');
      const stream = await held(`${S}/${sessionId}/events`);
      const text = await stream.waitFor((sent) => sent.includes(': keepalive'), HEARTBEAT_WAIT_MS);
      expect(text).toContain('\n\n: keepalive\n\n');
      stream.close();
    },
    HEARTBEAT_WAIT_MS + 5_000
  );
});

describe('contract: the session routes with login on', { timeout: 60_000 }, () => {
  let server: ComposedServer | undefined;
  let cookie: Record<string, string>;
  let sessionId: string;

  beforeAll(async () => {
    server = await bootComposedServer();
    sessionId = await startChat(server);
    await until(server, sessionId, 'idle');
    cookie = await ownerCookie(server);
    // Asking for a password is the owner's own act, after their step-up (DOR-3330).
    await setup(
      server,
      'PATCH',
      '/api/config',
      { auth: { enabled: true } },
      await stepUpAt(server!.baseUrl, 'a-long-password-1'),
      'a-long-password-1'
    );
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    await server?.close();
  }, 30_000);

  it('refuses a caller with no credential at the session gate', async () => {
    for (const [method, url, body] of [
      ['GET', S],
      ['GET', `${S}/recent`],
      ['GET', `${S}/pending-interactions`],
      ['GET', `${S}/${sessionId}`],
      ['GET', `${S}/${sessionId}/messages`],
      ['GET', `${S}/${sessionId}/events`],
      ['GET', `${S}/${sessionId}/nonexistent`],
      ['PATCH', `${S}/${sessionId}`, { title: 'x' }],
      ['POST', `${S}/${sessionId}/messages`, { content: 'hi' }],
      ['POST', `${S}/${sessionId}/answers`, { kind: 'approve', toolCallId: 't' }],
      ['POST', `${S}/${sessionId}/interrupt`],
      ['POST', `${S}/${sessionId}/devtools/recording`],
    ] as const) {
      await checkContractCase(server!.baseUrl, {
        name: `${method} ${url}`,
        method,
        path: url,
        ...(body ? { body } : {}),
        expect: { status: 401, headers: JSON_TYPE, schema: AUTH_REQUIRED },
      });
    }
    await checkContractCase(server!.baseUrl, {
      name: 'an unverified agent',
      path: S,
      headers: AGENT,
      expect: { status: 401, headers: JSON_TYPE, schema: AUTH_REQUIRED },
    });
  });

  it('reads and streams for the owner’s cookie', async () => {
    const list = await call(
      server,
      'GET',
      `${S}?cwd=${encodeURIComponent(WORK)}`,
      undefined,
      cookie
    );
    expect(list.status).toBe(200);
    expect((list.json.sessions as { id: string }[]).map((s) => s.id)).toContain(sessionId);

    const stream = await openStream(server, `${S}/${sessionId}/events`, cookie);
    expect(stream.status).toBe(200);
    for (const [name, want] of Object.entries(STREAM_HEADERS)) {
      expect(stream.headers[name], `header ${name}`).toBe(want);
    }
    expect(await stream.waitFor((text) => framesOf(text).length >= 1)).toMatch(
      /^event: snapshot\n/
    );
    stream.close();

    // Answering is the person's, by cookie; there is nothing pending here.
    expect(
      await call(
        server,
        'POST',
        `${S}/${sessionId}/answers`,
        { kind: 'approve', toolCallId: 't' },
        cookie
      )
    ).toMatchObject({ status: 409, json: { code: 'already_resolved' } });
  });
});
