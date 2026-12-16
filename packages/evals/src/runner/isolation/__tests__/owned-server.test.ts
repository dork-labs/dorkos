import { afterEach, expect, it, vi } from 'vitest';
import {
  createByteLane,
  createRunAuthority,
  createRunSpawnPort,
} from '@dorkos/test-utils/run-custody';
import { ServerBootCleanupError } from '../../eval-server.js';
import { launchOwnedServer } from '../owned-server.js';

afterEach(() => vi.restoreAllMocks());

it.each([
  'leader exited',
  'late stderr',
  'held stderr',
  'uncertain cancellation',
  'unconfirmed guardian',
])('joins the whole eval scope (%s)', async (outcome) => {
  const signal = new AbortController();
  const connection = { endpointId: 'fixture', token: 'fixture' };
  const steps: string[] = [];
  const late = outcome.endsWith('stderr') ? createByteLane() : undefined;
  const authority = createRunAuthority();
  const main = authority.openMain(new AbortController().signal);
  const port = createRunSpawnPort({
    authority,
    main,
    scope: authority.openScope(main, new AbortController().signal),
    cleanupMs: 5_000,
    async launch(request, endpoint) {
      endpoint.own((_reason, deadline) => {
        steps.push('stop');
        if (outcome === 'held stderr') vi.spyOn(Date, 'now').mockReturnValue(deadline);
        else if (late)
          setImmediate(async () => {
            await late.writer.write(Buffer.from('last line'));
            late.writer.end();
          });
        return outcome === 'uncertain cancellation'
          ? { kind: 'cleanup-uncertain', reason: 'lost reply' }
          : { kind: 'cleaned-owned' };
      });
      if (outcome === 'uncertain cancellation') {
        signal.abort();
        return;
      }
      endpoint.spawned({ pid: 17, executable: request.executable });
      endpoint.stdout?.end();
      await endpoint.stderr!.write(Buffer.from('fixture exit'));
      endpoint.exited({ code: 7, signal: null });
    },
  });
  const pending = launchOwnedServer(
    {
      executable: '/fixture/node',
      argv: [],
      cwd: '/fixture',
      env: {},
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    },
    'http://127.0.0.1:1',
    signal.signal,
    '/fixture/observer',
    {
      allocatePosixSocketDirectory: async () => ({
        directory: '/fixture',
        identity: { device: '0', inode: '1' },
        async remove() {
          steps.push('remove');
          return 'closed';
        },
      }),
      openPosixGuardian: async ({ observer }) => {
        expect(observer).toBe('/fixture/observer');
        return {
          connection,
          scopeConnected: Promise.resolve(),
          scopeEnded: Promise.resolve(),
          closeMain() {
            steps.push('main');
          },
          async join() {
            steps.push('join');
            return outcome === 'unconfirmed guardian' ? 'cleanup-uncertain' : 'closed';
          },
        };
      },
      async connectPosixScope(options) {
        expect(options.connection).toBe(connection);
        expect(options.graceMs).toBe(0);
        return {
          port: {
            async start(request, signal) {
              const child = await port.start(request, signal);
              if (late) child.stderr = late.reader;
              return child;
            },
          },
          close() {
            steps.push('scope');
          },
        };
      },
    }
  );
  if (outcome === 'uncertain cancellation') {
    await expect(pending).rejects.toBeInstanceOf(ServerBootCleanupError);
    await expect(pending).rejects.toThrow(/aborted/i);
    expect(steps).toEqual(['stop', 'scope', 'main', 'join']);
    return;
  }
  const server = await pending;
  const exit = await server.exited;
  expect(exit).toEqual({ code: 7, signal: null, stderr: late ? '' : 'fixture exit' });
  const stopping = server.kill();
  expect(server.kill()).toBe(stopping);
  if (outcome === 'unconfirmed guardian') {
    await expect(stopping).rejects.toThrow('could not be confirmed');
    expect(steps).toEqual(['stop', 'scope', 'main', 'join']);
    return;
  }
  await stopping;
  if (outcome === 'held stderr') {
    expect(exit.stderr).toContain('output was interrupted');
    late?.writer.end();
  } else if (late) expect(exit.stderr).toBe('last line');
  expect(steps).toEqual(['stop', 'scope', 'main', 'join', 'remove']);
});
