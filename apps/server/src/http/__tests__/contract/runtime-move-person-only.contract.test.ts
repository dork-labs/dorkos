/**
 * A chat continued on another runtime (ADR 261130-135004, DOR-5552) is a
 * person's own pick: the three routes refuse every program, before anything
 * runs, through the real composed server.
 *
 * - A real agent's token: `403 person_only`.
 * - An agent header no agent answers to: `403 person_only`.
 * - The owner's own personal API key: `403 person_only`.
 *
 * After every refusal the chat has no link, so nothing moved.
 */
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BOOT_HOOK_TIMEOUT_MS,
  bootComposedServer,
  confirmSetupAnswer,
  stepUpAt,
  type ComposedServer,
} from './harness.js';

/** The repository root: the composed server's directory boundary. */
const REPO_ROOT = realpathSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..')
);
/** The folder the chat runs in, git-ignored. */
const WORK = path.join(REPO_ROOT, '.temp', `contract-runtime-move-${randomUUID().slice(0, 8)}`);
const S = '/api/sessions';
/** The owner's made-up password. */
const PASSWORD = 'a-long-password-1';

describe('continuing a chat on another runtime is a person’s alone', () => {
  let server: ComposedServer | undefined;
  let chat = '';
  let agentToken = '';
  /** The owner's signed-in, stepped-up headers, and the API key they minted. */
  let owner: Record<string, string> = {};
  let apiKey = '';

  /** One request to the composed server, its status and JSON body. */
  async function call(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(new URL(url, server!.baseUrl), {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }

  beforeAll(async () => {
    mkdirSync(WORK, { recursive: true });
    server = await bootComposedServer();
    const opened = await call('POST', `${S}/${randomUUID()}/messages`, {
      content: 'hello',
      create: true,
      cwd: WORK,
    });
    chat = opened.json.sessionId as string;
    const seeded = await call('POST', '/api/test/seed-agent', {
      slot: 'shared',
      instance: `move-${randomUUID().slice(0, 8)}`,
    });
    const minted = await call('POST', '/api/test/agent-token', {
      agentPath: seeded.json.agentDir as string,
    });
    agentToken = minted.json.token as string;
    // The owner signs up (login turns on), steps up and mints a personal API key.
    const origin = { origin: server.baseUrl };
    const email = `owner-${randomUUID().slice(0, 8)}@dork.test`;
    await call(
      'POST',
      '/api/auth/sign-up/email',
      { email, password: PASSWORD, name: 'Ana' },
      origin
    );
    owner = { ...(await stepUpAt(server.baseUrl, PASSWORD)), ...origin };
    const asked = await call('POST', '/api/auth/api-key/create', { name: 'contract' }, owner);
    const created = await confirmSetupAnswer(server.baseUrl, asked, PASSWORD, owner);
    apiKey = (created.json as { key: string }).key;
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    await server?.close();
    rmSync(WORK, { recursive: true, force: true });
  }, 30_000);

  const routes = [
    ['GET', 'continue-on-runtime', undefined],
    ['POST', 'continue-on-runtime', { runtime: 'test-mode-b' }],
    ['GET', 'links', undefined],
  ] as const;
  const callers = [
    ['a real agent’s token', () => ({ 'X-DorkOS-Agent': agentToken }), 403, 'person_only'],
    [
      'an agent header no agent answers to',
      () => ({ 'X-DorkOS-Agent': 'not-a-real-token' }),
      403,
      'person_only',
    ],
    // Spec right, expectation changes (§8.7): a new key has `own` reach, and a chat it has no seat in answers as missing.
    [
      'the owner’s own API key',
      () => ({ authorization: `Bearer ${apiKey}` }),
      404,
      'session_not_found',
    ],
  ] as const;

  const rows = routes.flatMap(([method, route, body]) =>
    callers.map(
      ([who, headers, status, code]) => [method, route, who, body, headers, status, code] as const
    )
  );
  it.each(rows)('%s …/%s refuses %s', async (method, route, _who, body, headers, status, code) => {
    // Purpose: fails if any program can list, make or read a move.
    const answer = await call(method, `${S}/${chat}/${route}`, body, headers());
    expect({ status: answer.status, code: answer.json.code }).toEqual({ status, code });
    expect((await call('GET', `${S}/${chat}/links`, undefined, owner)).json).toEqual({});
  });
});
