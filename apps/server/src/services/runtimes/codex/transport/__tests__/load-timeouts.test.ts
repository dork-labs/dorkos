import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeAppServerHarness, PERSON_HOME } from '../../__tests__/app-server-harness.js';
import { parkedTurn } from '../../__tests__/fake-app-server.js';
import { rest, until } from '../../__tests__/turn-stream.js';
import { codexLoadGuard } from '../../policy/profile-load.js';
import type { CodexAppServerPool } from '../../app-server/process-pool.js';
import { CodexRpcTimeoutError } from '../../app-server/protocol/errors.js';
import { CodexProfileTooLongError } from '../../policy/mac-profile-size.js';
import { acquireCodexProcess } from '../acquire-codex-process.js';
import { failedSetup } from '../app-server-turn-failures.js';
import type { AppServerTransportOptions } from '../app-server-transport.js';

const errorOf = (err: unknown) => [...failedSetup('made-up-chat', err)][0]!.data;

describe('a chat whose last start timed out', () => {
  it('starts no process for a retry, and says when to try again', async () => {
    const home = '/probe/load-timeouts/codex';
    const started = vi.fn();
    const pool = { acquire: started } as unknown as CodexAppServerPool;
    const options = {
      environment: { person: () => ({ CODEX_HOME: home }) },
    } as unknown as AppServerTransportOptions;
    const acquire = (cwd: string) =>
      acquireCodexProcess(
        { binary: '/opt/codex', launch: { home: 'person' }, cwd } as never,
        [],
        pool,
        options
      );
    const timedOut = () => Promise.reject(new CodexRpcTimeoutError('thread/start', 60_000));
    await codexLoadGuard.run(home, '/probe/desk', timedOut, () => {}).catch(() => {});

    const refused = await acquire('/probe/desk').catch((err: unknown) => err);
    expect(started).not.toHaveBeenCalled();
    expect(errorOf(refused)).toEqual({
      message: 'Codex took too long to start here. Try again in a minute.',
      code: 'codex_load_timed_out',
    });
    await acquire('/probe/other');
    expect(started).toHaveBeenCalledOnce();
  });
});

describe('chats that share a process that was given up', () => {
  let h: ReturnType<typeof makeAppServerHarness>;
  afterEach(() => h.pool.shutdown());

  it('load again in the new process, and the old one’s end doesn’t touch them', async () => {
    h = makeAppServerHarness();
    await h.run(h.request({ sessionId: 'idle' }));
    const fakes = h.host.home(PERSON_HOME).processes;
    fakes[0]!.home.nextTurn(parkedTurn);
    const open = h.transport.runTurn(h.request({ sessionId: 'open' }));
    await until(open, 'text_delta');
    h.pool.list()[0]!.abandonLoad();

    const bound = h.bindings.find((binding) => binding.sessionId === 'idle')!.threadId;
    const events = await h.run(h.request({ sessionId: 'idle', boundThreadId: bound }));
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(fakes).toHaveLength(2);
    expect(fakes[1]!.requestsOf('thread/resume')).toHaveLength(1);
    expect(fakes[1]!.requestsOf('turn/start')).toHaveLength(1);

    await h.transport.interrupt('open');
    await rest(open);
    await vi.waitFor(() => expect(h.pool.list()).toHaveLength(1));
    await h.run(h.request({ sessionId: 'idle', boundThreadId: bound }));
    // Still loaded there: nothing was forgotten when the old process went.
    expect(fakes[1]!.requestsOf('thread/resume')).toHaveLength(1);
  });

  it('move to a new process when they were waiting for a place', async () => {
    h = makeAppServerHarness();
    const home = h.host.home(PERSON_HOME);
    home.config = { model: 'gone', model_provider: 'openai' };
    const model = {
      model: 'available',
      displayName: 'available',
      description: '',
      isDefault: true,
      supportedReasoningEfforts: [],
    };
    home.modelList = () => ({ data: [model], nextCursor: null });
    const ends: Array<() => void> = [];
    const slow = () => new Promise<void>((done) => ends.push(done));
    const held = ['/a', '/b'].map((cwd) => codexLoadGuard.run(PERSON_HOME, cwd, slow, () => {}));
    const turn = h.run(h.request({ sessionId: 'waiting', settings: { model: 'gone' } }));
    await vi.waitFor(() => expect(h.pool.list()[0]?.version).toBeTruthy());
    h.pool.list()[0]!.abandonLoad();
    for (const end of ends) end();
    await Promise.all(held);

    const events = await turn;
    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    // The new process is asked for the chat's own model, so the swap is still said.
    expect(events.filter((event) => event.type === 'model_substituted')).toHaveLength(1);
    expect(home.processes.map((fake) => fake.requestsOf('thread/start').length)).toEqual([0, 1]);
  });

  it('are told, rather than run there, when a new sign-in needs a load', async () => {
    h = makeAppServerHarness();
    const env = { DORKOS_MCP_HDR_N: 'Bearer old' };
    const servers = {
      made: {
        url: 'https://made-up.example/mcp',
        env_http_headers: { Authorization: 'DORKOS_MCP_HDR_N' },
      },
    };
    const ask = (value: string, boundThreadId?: string) =>
      h.request({
        sessionId: 'signed-in',
        ...(boundThreadId === undefined ? {} : { boundThreadId }),
        tools: {
          agentTokenEnv: {},
          managed: { servers, env: { ...env, DORKOS_MCP_HDR_N: value } },
          dorkosTools: null,
          connectorTools: null,
        },
      });
    await h.run(ask('Bearer old'));
    const process = h.pool.list()[0]!;
    const fake = h.host.home(PERSON_HOME).processes[0]!;
    const request = process.client.request.bind(process.client);
    vi.spyOn(process.client, 'request').mockImplementation(((method: string, ...rest: never[]) =>
      method === 'thread/fork'
        ? Promise.reject(new CodexRpcTimeoutError(method, 60_000))
        : request(method as never, ...(rest as [never]))) as never);
    const events = await h.run(ask('Bearer new', h.bindings[0]!.threadId));
    expect(events.map((event) => event.type)).toEqual(['error', 'done']);
    expect(events[0]!.data).toMatchObject({ code: 'codex_load_timed_out' });
    expect(fake.requestsOf('turn/start')).toHaveLength(1);
  });
});

it('says plainly that the list of protected files is too long', () => {
  expect(errorOf(new CodexProfileTooLongError(900_000))).toEqual({
    message: 'Codex can’t start here. Its list of protected files is too long.',
    code: 'codex_profile_too_long',
  });
});
