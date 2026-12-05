/**
 * DOR-2724. In a sealed loopback-only lane with the workspace already built:
 * pnpm heavy pnpm --dir apps/e2e exec tsx opencode-native/run.ts
 *
 * The restart scenario replies only with text. Add --image-input for one
 * ordinary upload and a single native read of the picture instead.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { HistoryMessage, SessionListResponse } from '@dorkos/shared/types';
import {
  pinnedOpenCode,
  OFFLINE_PROXY_ENV,
} from '../../server/src/services/runtimes/opencode/__tests__/pinned-opencode.js';
import { assertNativeFixtureLoopback } from '../../server/src/startup/test-composition/native-fixture-environment.js';
import { isolatedHomeEnv, throwawayHomeOf } from '../throwaway-home.js';
import {
  bootHost,
  fixturePorts,
  isListening,
  stopHost,
  waitFor,
  type FixtureHost,
} from './host.js';
import { openSessionListEvents } from './session-list-events.js';
import { startFixtureModel, type TextMessage } from './text-model.js';

const SEED = 'Please remember the cedar box.';
const FOLLOW_UP = 'Please record this new line.';
const MODEL = 'fake/x';
const GIT_STATUS = '<git_status>\nIs git repo: false\n</git_status>';
const TURN_MS = 150_000;
const CLIENT = randomUUID();
const HELPERS_OFF = { role: 'assistant', content: '', part: 'opencode_helpers_off' } as const;

function writeJson(path: string, data: object) {
  writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
}

function profile(root: string, modelUrl: string, images: boolean) {
  const dorkHome = join(root, 'data');
  const project = join(root, 'project');
  const home = throwawayHomeOf(dorkHome);
  const env = isolatedHomeEnv(home);
  const cache = join(home, '.cache');
  const state = join(home, '.local', 'state');
  const tmp = join(root, 'tmp');
  for (const dir of [
    join(home, '.claude'),
    join(home, '.codex'),
    join(home, '.config', 'opencode'),
    join(home, '.local', 'share', 'opencode'),
    cache,
    state,
    join(project, '.git'),
    tmp,
  ]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  writeJson(join(home, '.config', 'opencode', 'opencode.json'), {
    autoupdate: false,
    enabled_providers: ['fake'],
    model: MODEL,
    small_model: MODEL,
    provider: {
      fake: {
        npm: '@ai-sdk/openai-compatible',
        options: { baseURL: modelUrl, apiKey: 'fixture-only' },
        models: {
          x: {
            name: 'x',
            tool_call: true,
            ...(images && {
              attachment: true,
              modalities: { input: ['text', 'image'], output: ['text'] },
            }),
          },
        },
      },
    },
  });
  writeJson(join(dorkHome, 'marketplaces.json'), {
    version: 1,
    sources: [
      {
        name: 'e2e-local-marketplace',
        source: pathToFileURL(join(import.meta.dirname, '../fixtures/local-marketplace')).href,
        enabled: true,
        addedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });
  return {
    ...env,
    ...OFFLINE_PROXY_ENV,
    NODE_ENV: 'development',
    PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
    TMPDIR: tmp,
    XDG_CACHE_HOME: cache,
    XDG_STATE_HOME: state,
    DORK_HOME: dorkHome,
    DORKOS_BOUNDARY: root,
    DORKOS_DEFAULT_CWD: project,
    DORKOS_HOST: '127.0.0.1',
    DORKOS_TEST_RUNTIME: 'true',
    DORKOS_TELEMETRY_DISABLED: '1',
    DORKOS_CLOUD_CREDITS: '0',
    DORKOS_SEARCH_NO_EXTERNAL_HISTORY: 'true',
    DORKOS_NO_ROOM_INTRODUCTIONS: 'true',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
  };
}

function configure(dorkHome: string, binaryPath: string, sidecarPort: number) {
  writeJson(join(dorkHome, 'config.json'), {
    runtimes: {
      codex: { enabled: false },
      doe: { enabled: false },
      opencode: { enabled: true, binaryPath, port: sidecarPort, defaultModel: MODEL },
    },
  });
}

function apiOf(host: FixtureHost, interrupted: AbortSignal) {
  return async function api<T>(path: string, status: number, data?: object): Promise<T> {
    const form = data instanceof FormData;
    const response = await fetch(host.origin + path, {
      signal: AbortSignal.any([interrupted, AbortSignal.timeout(TURN_MS)]),
      headers: { 'X-Client-Id': CLIENT, ...(!form && { 'Content-Type': 'application/json' }) },
      ...(data && { method: 'POST', body: form ? data : JSON.stringify(data) }),
    });
    assert.equal(response.status, status, `HTTP ${path}`);
    return (await response.json()) as T;
  };
}

type Api = ReturnType<typeof apiOf>;

function expectListResult(
  { sessions, nextCursor, warnings }: SessionListResponse,
  ...chatIds: string[]
) {
  assert.equal(warnings, undefined);
  assert.equal(nextCursor, null);
  assert.ok(sessions.every((session) => session.runtime === 'opencode'));
  assert.deepEqual(sessions.map((session) => session.id).sort(), chatIds.sort());
}

async function expectListed(api: Api, project: string, ...chatIds: string[]) {
  const query = new URLSearchParams({ cwd: project, runtime: 'opencode' });
  expectListResult(await api<SessionListResponse>(`/api/sessions?${query}`, 200), ...chatIds);
}

async function history(api: Api, chat: string): Promise<Array<TextMessage | typeof HELPERS_OFF>> {
  const { messages } = await api<{ messages: HistoryMessage[] }>(
    `/api/sessions/${chat}/messages`,
    200
  );
  return messages.map(({ id, role, content, parts, toolCalls, messageType }) => {
    assert.ok(!toolCalls?.length, 'The fixture transcript recorded a tool action.');
    assert.equal(messageType, undefined, 'Unexpected transcript metadata.');
    if (content === '') {
      // The native turn left helpers off. DorkOS persists this visible notice
      // separately from the words the model wrote and receives on resume.
      assert.equal(role, 'assistant');
      assert.match(id, /^opencode-helpers-off-\d+$/);
      assert.deepEqual(parts, [{ type: 'opencode_helpers_off' }]);
      return HELPERS_OFF;
    }
    const text = (parts ?? []).map((part) => {
      if (part.type !== 'text') throw new Error(`Unexpected transcript part: ${part.type}`);
      return part.text;
    });
    if (text.length) assert.equal(text.join('\n').trim(), content);
    return { role, content };
  });
}

async function send(
  api: Api,
  project: string,
  input: { chat: string; content: string; create?: true; previousRun?: string; detail?: false },
  interrupted: AbortSignal
) {
  const { sessionId: chat } = await api<{ sessionId: string }>(
    `/api/sessions/${input.chat}/messages`,
    202,
    {
      cwd: project,
      content: input.content,
      ...(input.create && { create: true, runtime: 'opencode' }),
    }
  );
  assert.ok(chat, 'A turn must return a canonical chat identity.');
  if (!input.create) assert.equal(chat, input.chat);
  let completed: ChatRun | undefined;
  await waitFor(
    async () => {
      const { runs } = await api<{ runs: ChatRun[] }>(`/api/sessions/${chat}/runs`, 200);
      const run = runs.at(-1);
      if (!run || run.id === input.previousRun) return false;
      assert.equal(run.waitingOnPerson, false, 'Unexpected approval on the fixture turn.');
      if (!run.ending) return false;
      assert.equal(run.ending, 'completed');
      assert.equal(run.openedBy, 'caller');
      assert.equal(run.attempt, 1);
      completed = run;
      return true;
    },
    TURN_MS,
    'ordinary turn completion',
    interrupted
  );
  assert.ok(completed);
  if (input.detail !== false)
    assert.equal(
      (await api<{ runtime: string }>(`/api/sessions/${chat}`, 200)).runtime,
      'opencode'
    );
  return { chat, runId: completed.id };
}

function nativeIds(dorkHome: string) {
  const db = new Database(join(dorkHome, 'dork.db'), { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare('SELECT session_id, oc_session_id FROM opencode_sessions').all() as {
      session_id: string;
      oc_session_id: string;
    }[];
    return new Map(rows.map(({ session_id, oc_session_id }) => [session_id, oc_session_id]));
  } finally {
    db.close();
  }
}

async function run() {
  assertNativeFixtureLoopback('native OpenCode host fixture');
  const image =
    process.argv[2] === '--image-input'
      ? (await import('./image-input.js')).imageScenario()
      : undefined;
  const binary = pinnedOpenCode();
  assert.ok(binary, 'This platform has no checked-in OpenCode executable pin.');
  const root = realpathSync(mkdtempSync('/tmp/dorkos-opencode-restart-'));
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('The OpenCode restart witness was interrupted.'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const { signal } = controller;
  const hosts: FixtureHost[] = [];
  let model: Awaited<ReturnType<typeof startFixtureModel>> | undefined;
  const failures: unknown[] = [];

  const drive = async () => {
    model = await startFixtureModel(image?.reply);
    const env = profile(root, model.url, !!image);
    const { DORK_HOME: dorkHome, DORKOS_DEFAULT_CWD: project } = env;
    const [seedReply, resumedReply, freshReply] = model.replies;
    const seed: TextMessage = { role: 'user', content: SEED };
    const followUp: TextMessage = { role: 'user', content: FOLLOW_UP };
    const seedAnswer: TextMessage = { role: 'assistant', content: seedReply };
    // The plain fixture folder contributes this exact separate synthetic part
    // on every send. OpenCode retains it with the original user turn on resume.
    const seedInput: TextMessage = { role: 'user', content: GIT_STATUS + SEED };
    const followUpInput: TextMessage = { role: 'user', content: GIT_STATUS + FOLLOW_UP };
    const initialHistory = [seed, HELPERS_OFF, seedAnswer];
    const ports = await fixturePorts();
    configure(dorkHome, binary, ports[1]);
    const first = await bootHost(ports, env, join(root, 'host-1.log'), hosts, signal);
    const before = apiOf(first, signal);
    const content = image
      ? await image.upload(project, (form) =>
          before(`/api/uploads?cwd=${encodeURIComponent(project)}`, 200, form)
        )
      : SEED;
    const original = await send(
      before,
      project,
      { chat: randomUUID(), content, create: true, detail: image ? undefined : false },
      signal
    );
    if (image) {
      const { messages } = await before<{ messages: HistoryMessage[] }>(
        `/api/sessions/${original.chat}/messages`,
        200
      );
      await image.verify(messages);
      assert.deepEqual(model.failures, []);
    } else {
      assert.deepEqual(await history(before, original.chat), initialHistory);
      assert.deepEqual(model.requests, [[seedInput]]);
      await expectListed(before, project, original.chat);
    }
    assert.equal(await isListening(first.sidecarPort), true);
    await stopHost(first, true);
    hosts.pop();
    const initialIds = nativeIds(dorkHome);
    assert.equal(initialIds.size, 1);
    const nativeId = initialIds.get(original.chat);
    assert.match(nativeId ?? '', /^ses_/);
    if (image) return;

    const second = await bootHost(ports, env, join(root, 'host-2.log'), hosts, signal);
    assert.notEqual(first.child.pid, second.child.pid);
    const after = apiOf(second, signal);
    // Connecting /api/events only subscribes to the person event fan-out; it does not boot OpenCode.
    const discovery = await openSessionListEvents(second.origin, CLIENT, signal);
    try {
      const query = new URLSearchParams({ cwd: project, runtime: 'opencode' });
      const cold = await after<SessionListResponse>(`/api/sessions?${query}`, 200);
      if (cold.warnings !== undefined) {
        assert.deepEqual(cold.warnings, [
          { runtime: 'opencode', message: 'listSessions timed out after 2000ms' },
        ]);
        assert.deepEqual(cold.sessions, []);
        assert.equal(cold.nextCursor, null);
      } else expectListResult(cold, original.chat);
      // No project/detail/history request can warm or retry discovery before this exact live row.
      await discovery.expectChat(original.chat, project);
      if (cold.warnings !== undefined) await expectListed(after, project, original.chat);
    } finally {
      await discovery.close();
    }
    assert.deepEqual(await history(after, original.chat), initialHistory);
    const resumed = await send(
      after,
      project,
      {
        chat: original.chat,
        content: FOLLOW_UP,
        previousRun: original.runId,
      },
      signal
    );
    assert.deepEqual(await history(after, resumed.chat), [
      ...initialHistory,
      followUp,
      { role: 'assistant', content: resumedReply },
    ]);
    const fresh = await send(
      after,
      project,
      {
        chat: randomUUID(),
        content: FOLLOW_UP,
        create: true,
      },
      signal
    );
    assert.notEqual(fresh.chat, original.chat);
    assert.deepEqual(await history(after, fresh.chat), [
      followUp,
      HELPERS_OFF,
      { role: 'assistant', content: freshReply },
    ]);
    assert.deepEqual(model.requests, [
      [seedInput],
      [seedInput, seedAnswer, followUpInput],
      [followUpInput],
    ]);
    assert.deepEqual(model.failures, []);
    await expectListed(after, project, original.chat, fresh.chat);
    assert.equal(await isListening(second.sidecarPort), true);
    await stopHost(second, true);
    hosts.pop();
    const finalIds = nativeIds(dorkHome);
    assert.equal(finalIds.size, 2);
    assert.equal(finalIds.get(original.chat), nativeId);
    assert.match(finalIds.get(fresh.chat) ?? '', /^ses_/);
    assert.notEqual(finalIds.get(fresh.chat), nativeId);
  };
  try {
    await drive();
  } catch (error) {
    failures.push(error);
    if (image && model?.failures.length) failures.push(new Error(model.failures[0]));
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    const cleanup = await Promise.allSettled([
      ...hosts.map((host) => stopHost(host, false)),
      ...(model ? [model.close()] : []),
    ]);
    for (const result of cleanup) {
      if (result.status === 'rejected') failures.push(result.reason);
    }
  }
  if (failures.length) {
    console.error(`Private fixture logs retained at ${root}`);
    throw new AggregateError(failures, 'OpenCode host witness failed.');
  }
  rmSync(root, { recursive: true });
  console.log(
    image
      ? 'OpenCode sent the uploaded PNG pixels in one completed turn.'
      : 'OpenCode kept earlier text after a DorkOS host restart. The fresh chat received only its own text.'
  );
}

await run();
