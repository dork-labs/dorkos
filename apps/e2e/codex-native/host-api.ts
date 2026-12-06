import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import Database from 'better-sqlite3';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import { API_PORT, PROVIDER_URL } from './lane.js';

/** Start the fixture-owned API with an identifiable version. */
export type Boot = (
  version: string
) => Promise<{ pid: number | undefined; close(): Promise<void> }>;
/** Read the native binding only after the corresponding API process has exited. */
export function bindings(dorkHome: string) {
  const db = new Database(join(dorkHome, 'dork.db'), { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare('SELECT session_id, thread_id FROM codex_threads').all() as {
      session_id: string;
      thread_id: string;
    }[];
    return new Map(rows.map(({ session_id, thread_id }) => [session_id, thread_id]));
  } finally {
    db.close();
  }
}

/** Drive ordinary chat turns on the identified local API, with bounded requests. */
export function hostApi(boot: Boot, project: string, interrupted: AbortSignal) {
  const client = randomUUID();
  const deadline = () => AbortSignal.any([interrupted, AbortSignal.timeout(150_000)]);
  async function api<T>(path: string, data?: object, signal = deadline()): Promise<T> {
    const form = data instanceof FormData;
    const response = await fetch(`http://127.0.0.1:${API_PORT}/api/${path}`, {
      signal,
      headers: { 'X-Client-Id': client, ...(!form && { 'Content-Type': 'application/json' }) },
      ...(data && { method: 'POST', body: form ? data : JSON.stringify(data) }),
    });
    assert.equal(response.status, data && !form ? 202 : 200, path);
    return (await response.json()) as T;
  }
  async function start() {
    const version = `0.0.0-codex-fixture-${randomUUID()}`;
    const host = await boot(version);
    assert.ok(host.pid);
    assert.equal((await api<{ version: string }>('health')).version, version);
    return host;
  }
  async function send(content: string, previous?: { chat: string; runId: string }) {
    const signal = deadline();
    const { sessionId: chat } = await api<{ sessionId: string }>(
      `sessions/${previous?.chat ?? randomUUID()}/messages`,
      { content, cwd: project, ...(!previous && { create: true, runtime: 'codex' }) },
      signal
    );
    assert.ok(chat);
    if (previous) assert.equal(chat, previous.chat);
    while (true) {
      const { runs } = await api<{ runs: ChatRun[] }>(`sessions/${chat}/runs`, undefined, signal);
      const run = runs.at(-1);
      if (run && run.id !== previous?.runId) {
        assert.equal(run.waitingOnPerson, false);
        if (run.ending) {
          assert.equal(run.ending, 'completed');
          assert.equal(run.openedBy, 'caller');
          assert.equal(run.attempt, 1);
          assert.equal((await api<{ runtime: string }>(`sessions/${chat}`)).runtime, 'codex');
          return { chat, runId: run.id };
        }
      }
      await setTimeout(150, undefined, { signal });
    }
  }

  async function checkProvider() {
    const response = await fetch(`${PROVIDER_URL}/fixture/status`, { signal: deadline() });
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { failure: string | null }).failure, null);
  }
  return { start, api, send, checkProvider };
}
