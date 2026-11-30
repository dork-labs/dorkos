/**
 * T6e (DOR-5511, spec `turns-survive-restarts` §3.9, F51): a move to another
 * account is a person's own start only when a route proved the person asked
 * for it. Every agent's request is refused at the continue route, before the
 * continue service runs, so no run is saved and no new chat opens: nothing an
 * agent sends makes a move a person's.
 *
 * - An agent token that is not real, on its own chat: `401 agent_identity_unverified`.
 * - A real agent's token, on its own chat: `403 person_only`.
 * - Any agent, on a person's chat it may not see: `404 session_not_found`.
 */
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BOOT_HOOK_TIMEOUT_MS, bootComposedServer, type ComposedServer } from './harness.js';

/** The repository root: the composed server's directory boundary. */
const REPO_ROOT = realpathSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..')
);
/** The folder the chats run in, git-ignored. */
const WORK = path.join(REPO_ROOT, '.temp', `contract-account-move-${randomUUID().slice(0, 8)}`);
const S = '/api/sessions';

/** An agent token that is not real, as a forged tool call presents it. */
const NOT_REAL = { 'X-DorkOS-Agent': 'not-a-real-token' };

describe('a move asked for by an agent (§3.9, F51)', () => {
  let server: ComposedServer | undefined;
  beforeAll(async () => {
    mkdirSync(WORK, { recursive: true });
    server = await bootComposedServer();
  }, BOOT_HOOK_TIMEOUT_MS);
  afterAll(async () => {
    await server?.close();
    rmSync(WORK, { recursive: true, force: true });
  }, 30_000);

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

  /** Open a chat with one message, as `headers`' caller; its canonical id. */
  async function openChat(cwd: string, headers: Record<string, string> = {}): Promise<string> {
    const opened = await call(
      'POST',
      `${S}/${randomUUID()}/messages`,
      { content: 'hello', create: true, cwd },
      headers
    );
    expect(opened.status).toBe(202);
    return opened.json.sessionId as string;
  }

  /** A real agent, registered with the server, and the token that proves it. */
  async function realAgent(): Promise<{ dir: string; header: Record<string, string> }> {
    const seeded = await call('POST', '/api/test/seed-agent', {
      slot: 'shared',
      instance: `move-${randomUUID().slice(0, 8)}`,
    });
    const dir = seeded.json.agentDir as string;
    const minted = await call('POST', '/api/test/agent-token', { agentPath: dir });
    return { dir, header: { 'X-DorkOS-Agent': minted.json.token as string } };
  }

  /** The chat's run ids and every chat in `cwd`, as the owner reads them. */
  async function snapshot(
    chat: string,
    cwd: string
  ): Promise<{ runs: unknown[]; chats: unknown[] }> {
    const runs = await call('GET', `${S}/${chat}/runs`);
    const chats = await call('GET', `${S}?cwd=${encodeURIComponent(cwd)}`);
    return {
      runs: (runs.json.runs as { id: string }[]).map((run) => run.id),
      chats: (chats.json.sessions as { id: string }[]).map((s) => s.id).sort(),
    };
  }

  /** Ask to move `chat` as `headers`' caller; the answer, and proof nothing started. */
  async function moveAs(chat: string, cwd: string, headers: Record<string, string>) {
    const before = await snapshot(chat, cwd);
    const answer = await call('POST', `${S}/${chat}/continue`, { account: 'spare' }, headers);
    // Refused before the continue service runs: no run saved, no new chat.
    expect(await snapshot(chat, cwd)).toEqual(before);
    return { status: answer.status, code: answer.json.code };
  }

  it('an agent token that is not real, on its own chat: 401 agent_identity_unverified', async () => {
    // Purpose: fails if a forged agent request can start a move as a person's own.
    const chat = await openChat(WORK, NOT_REAL);
    expect(await moveAs(chat, WORK, NOT_REAL)).toEqual({
      status: 401,
      code: 'agent_identity_unverified',
    });
  });

  it('a real agent, on its own chat: 403 person_only', async () => {
    const agent = await realAgent();
    const chat = await openChat(agent.dir, agent.header);
    expect(await moveAs(chat, agent.dir, agent.header)).toEqual({
      status: 403,
      code: 'person_only',
    });
  });

  it('an agent, on a person’s chat it may not see: 404 session_not_found', async () => {
    const chat = await openChat(WORK);
    expect(await moveAs(chat, WORK, NOT_REAL)).toEqual({
      status: 404,
      code: 'session_not_found',
    });
  });
});
