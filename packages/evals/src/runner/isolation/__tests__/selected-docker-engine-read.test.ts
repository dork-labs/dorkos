import { once } from 'node:events';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { DockerContainerTarget, SelectedDockerTransport } from '../selected-docker-custody.js';
import { selectDockerEndpoint } from '../selected-docker-endpoint.js';
import {
  captureDockerCliEnginePlan,
  localDockerEngineDial,
  pinnedDockerCliEngineDial,
  readDaemonId,
} from '../selected-docker-engine-wire.js';
import {
  type LocalDockerWorkload,
  selectDockerCustody,
  selectedDockerWorkloadObservation,
} from '../selected-docker-engine-read.js';

const id = 'a'.repeat(64);
const name = 'dorkos-eval-e8c1eb82-18aa-48d5-9af9-06e14dbd3b37';
const daemon = 'fixture-daemon-a';
const labels = {
  'dorkos-eval': '1',
  'dorkos-eval-run': 'fixture-run',
  'dorkos-eval-scope': 'fixture-scope',
};
const fixtureCli = String.raw`
const { existsSync, readFileSync, renameSync } = require('node:fs');
const { createConnection } = require('node:net');
const args = process.argv.slice(2);
const host = readFileSync('context-host', 'utf8');
const pinned = args[0] === '--context=fixture';
if (process.env.HOME !== process.cwd()) {
  process.exitCode = 1;
} else if (args[0] === 'context' || (pinned && args[1] === 'context')) {
  process.stdout.write(JSON.stringify(['fixture', host, false]), () => {
    if (pinned && existsSync('next-context-host')) renameSync('next-context-host', 'context-host');
  });
} else if (args.join(' ') === '--host=' + host + ' system dial-stdio' && host.startsWith('unix:///')) {
  const socket = createConnection(host.slice('unix://'.length));
  socket.on('error', () => { process.exitCode = 1; process.stdin.destroy(); });
  process.stdin.pipe(socket).pipe(process.stdout);
} else {
  process.exitCode = 1;
}
`;

function json(reply: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  reply.writeHead(status, { 'Content-Type': 'application/json' });
  const midpoint = Math.floor(body.length / 2);
  reply.write(body.slice(0, midpoint));
  reply.end(body.slice(midpoint));
}

function inspected(status: string, extraState: Record<string, unknown> = {}, fullId = id) {
  return {
    Id: fullId,
    Name: '/' + name,
    State: {
      Status: status,
      Running: status === 'running',
      Paused: false,
      Restarting: false,
      Dead: false,
      ...extraState,
    },
    Config: {
      Tty: false,
      Labels: { ...labels, 'other-fixture-label': 'exclude' },
      Env: ['FIXTURE_PRIVATE=exclude'],
    },
  };
}

async function engine(
  handle: (request: IncomingMessage, reply: ServerResponse) => void,
  selectedHost?: string,
  stubProjection = false
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dkr-')));
  const requests: { path: string | undefined; method: string | undefined; socket: Socket }[] = [];
  const sockets: Socket[] = [];
  const server = createServer((request, reply) => {
    requests.push({ path: request.url, method: request.method, socket: request.socket });
    handle(request, reply);
  });
  server.on('connection', (socket) => sockets.push(socket));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  const socketPath = join(root, 'engine.sock');
  server.listen(socketPath);
  await once(server, 'listening');

  const host = 'unix://' + socketPath;
  await writeFile(join(root, 'context-host'), selectedHost ?? host);
  const fixture = join(root, 'fixture.cjs');
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  await writeFile(fixture, fixtureCli);
  await writeFile(
    join(root, 'docker'),
    '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(fixture) + ' "$@"\n',
    { mode: 0o700 }
  );
  const signal = AbortSignal.timeout(4_000);
  const endpoint = await selectDockerEndpoint({
    cwd: root,
    env: { PATH: root, HOME: root },
    signal,
    ...(stubProjection ? { inspect: async () => JSON.stringify(['fixture', host, false]) } : {}),
  });
  return {
    endpoint,
    signal,
    requests,
    sockets,
    host,
    changeAfterNextProjection: (next: string) => writeFile(join(root, 'next-context-host'), next),
  };
}

const waitPath = '/containers/' + id + '/wait?condition=not-running';
const logsPath = '/containers/' + id + '/logs?stdout=1&stderr=1&follow=1&tail=200';
const mediaType = 'application/vnd.docker.multiplexed-stream';

function frame(stream: number, bytes: string) {
  const payload = Buffer.from(bytes);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

async function workload(
  wait: (reply: ServerResponse) => void,
  logs: (reply: ServerResponse) => void,
  container = inspected('running')
) {
  const fixture = await engine(
    (request, reply) => {
      if (request.method === 'GET' && request.url === '/info') json(reply, 200, { ID: daemon });
      else if (request.method === 'GET' && request.url === '/containers/' + id + '/json')
        json(reply, 200, container);
      else if (request.method === 'POST' && request.url === waitPath) wait(reply);
      else if (request.method === 'GET' && request.url === logsPath) logs(reply);
      else json(reply, 404, { message: 'unexpected fixture route' });
    },
    undefined,
    true
  );
  const observation = selectedDockerWorkloadObservation(
    localDockerEngineDial(fixture.endpoint),
    { endpointIdentity: fixture.host, daemonIdentity: daemon },
    { id, name, labels }
  );
  return { ...fixture, observation };
}

function output(reply: ServerResponse, bytes = frame(1, 'fixture output')) {
  reply.writeHead(200, { 'Content-Type': mediaType });
  reply.write(bytes.subarray(0, 5));
  reply.end(bytes.subarray(5));
}

function truncateBody(reply: ServerResponse, type: string, prefix: Buffer | string) {
  reply.writeHead(200, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(prefix) + 20 });
  reply.write(prefix, () => reply.destroy());
}

function closeDelimited(reply: ServerResponse, type: string, body: Buffer | string) {
  reply.useChunkedEncodingByDefault = false;
  reply.writeHead(200, { 'Content-Type': type, Connection: 'close' });
  reply.write(body);
  reply.end();
}

describe.skipIf(process.platform === 'win32')('selected fixture workload observation', () => {
  it('confirms same-socket owner identity before observing nonzero exit and separated output', async () => {
    const fixture = await workload(
      (reply) => json(reply, 200, { StatusCode: 7 }),
      (reply) => output(reply, Buffer.concat([frame(1, 'out'), frame(2, 'err'), frame(1, '—end')]))
    );
    await expect(fixture.observation.wait(fixture.signal)).resolves.toBe(7);
    await expect(fixture.observation.readOutput(fixture.signal)).resolves.toEqual({
      stdout: Buffer.from('out—end'),
      stderr: Buffer.from('err'),
    });
    const inspectPath = '/containers/' + id + '/json';
    expect(fixture.requests.map(({ method, path }) => [method, path])).toEqual([
      ['GET', '/info'],
      ['GET', inspectPath],
      ['POST', waitPath],
      ['GET', '/info'],
      ['GET', inspectPath],
      ['GET', logsPath],
    ]);
    expect(fixture.requests.map(({ socket }) => fixture.sockets.indexOf(socket))).toEqual([
      0, 0, 0, 1, 1, 1,
    ]);
  });

  it('keeps complete output when the wait connection closes before its claimed end', async () => {
    const fixture = await workload(
      (reply) => truncateBody(reply, 'application/json', '{"StatusCode":0}'),
      output
    );
    await expect(fixture.observation.wait(fixture.signal)).rejects.toThrow(/observation failed/);
    await expect(fixture.observation.readOutput(fixture.signal)).resolves.toEqual({
      stdout: Buffer.from('fixture output'),
      stderr: Buffer.alloc(0),
    });
  });

  it.each(['socket cut', 'short frame', 'output bound'] as const)(
    'keeps the exit result independently of %s',
    async (failure) => {
      const bytes = frame(2, 'fixture error lane');
      const fixture = await workload(
        (reply) => json(reply, 200, { StatusCode: 0, Error: null }),
        (reply) => {
          if (failure === 'socket cut') truncateBody(reply, mediaType, bytes);
          else if (failure === 'short frame') output(reply, bytes.subarray(0, -1));
          else output(reply, Buffer.alloc(1024 * 1024 + 1));
        }
      );
      await expect(fixture.observation.wait(fixture.signal)).resolves.toBe(0);
      await expect(fixture.observation.readOutput(fixture.signal)).rejects.toThrow(
        /observation failed/
      );
    }
  );

  it('does not accept a wait error body as a completed workload', async () => {
    const fixture = await workload(
      (reply) => json(reply, 200, { StatusCode: 0, Error: { Message: 'fixture unavailable' } }),
      output
    );
    await expect(fixture.observation.wait(fixture.signal)).rejects.toThrow(/observation failed/);
  });

  it('treats bare connection EOF as uncertain even after a complete JSON body or log frame', async () => {
    const fixture = await workload(
      (reply) => closeDelimited(reply, 'application/json', '{"StatusCode":0}'),
      (reply) => closeDelimited(reply, mediaType, frame(1, 'complete-looking fixture frame'))
    );
    await expect(fixture.observation.wait(fixture.signal)).rejects.toThrow(/observation failed/);
    await expect(fixture.observation.readOutput(fixture.signal)).rejects.toThrow(
      /observation failed/
    );
  });

  it('refuses an independently owned container before either terminal request', async () => {
    const container = inspected('running');
    container.Config.Labels['dorkos-eval-scope'] = 'other-fixture-scope';
    const fixture = await workload(
      (reply) => json(reply, 200, { StatusCode: 0 }),
      output,
      container
    );
    await expect(fixture.observation.wait(fixture.signal)).rejects.toThrow(/observation failed/);
    await expect(fixture.observation.readOutput(fixture.signal)).rejects.toThrow(
      /observation failed/
    );
    expect(fixture.requests.map(({ path }) => path)).toEqual([
      '/info',
      '/containers/' + id + '/json',
      '/info',
      '/containers/' + id + '/json',
    ]);
  });
});

async function inspect(
  transport: SelectedDockerTransport<LocalDockerWorkload>,
  target: DockerContainerTarget,
  signal: AbortSignal
) {
  const connection = await transport.open(signal);
  try {
    return await connection.inspect(target, signal);
  } finally {
    connection.close();
  }
}

describe.skipIf(process.platform === 'win32')('selected local Docker Engine inspection', () => {
  it('reuses the selected CLI channel and closes it permanently on owner cancellation', async () => {
    const fixture = await engine((_request, reply) => json(reply, 200, { ID: daemon }));
    const owner = new AbortController();
    const plan = await captureDockerCliEnginePlan(fixture.endpoint, fixture.signal);
    const open = pinnedDockerCliEngineDial(plan);
    const channel = await open(owner.signal);
    onTestFinished(async () => {
      channel.close();
      await channel.closed;
    });

    expect(await readDaemonId(channel.agent, fixture.signal)).toBe(daemon);
    expect(await readDaemonId(channel.agent, fixture.signal)).toBe(daemon);
    expect(fixture.requests.map(({ socket }) => fixture.sockets.indexOf(socket))).toEqual([0, 0]);

    owner.abort();
    await channel.closed;
    await expect(readDaemonId(channel.agent, fixture.signal)).rejects.toThrow(/observation failed/);
    await expect(open(owner.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fixture.sockets).toHaveLength(1);
  });

  it('proves the same daemon on each dial before reading the exact name or full ID', async () => {
    let current = inspected('created');
    const { endpoint, signal, requests, sockets } = await engine((request, reply) => {
      if (request.url === '/info') json(reply, 200, { ID: daemon, FixturePrivate: 'exclude' });
      else json(reply, 200, current);
    });
    const { pin, transport } = await selectDockerCustody(localDockerEngineDial(endpoint), signal);
    expect(pin.daemonIdentity).toBe(daemon);
    expect(await inspect(transport, { name }, signal)).toEqual({
      id,
      name,
      labels,
      state: 'created',
    });
    current = inspected('running');
    expect(await inspect(transport, { id }, signal)).toEqual({
      id,
      name,
      labels,
      state: 'running',
    });
    expect(requests.map(({ method, path }) => [method, path])).toEqual([
      ['GET', '/info'],
      ['GET', '/info'],
      ['GET', '/containers/' + name + '/json'],
      ['GET', '/info'],
      ['GET', '/containers/' + id + '/json'],
    ]);
    expect(requests.map(({ socket }) => sockets.indexOf(socket))).toEqual([0, 1, 1, 2, 2]);
  });

  it('reads the captured socket even when the context changes after validation', async () => {
    const alternate = await engine((request, reply) => {
      if (request.url === '/info') json(reply, 200, { ID: daemon });
      else json(reply, 200, inspected('exited'));
    });
    const selected = await engine((request, reply) => {
      if (request.url === '/info') json(reply, 200, { ID: daemon });
      else json(reply, 200, inspected('created'));
    });
    const { transport } = await selectDockerCustody(
      localDockerEngineDial(selected.endpoint),
      selected.signal
    );
    await selected.changeAfterNextProjection(alternate.host);
    expect(await inspect(transport, { id }, selected.signal)).toMatchObject({ state: 'created' });
    await expect(transport.open(selected.signal)).rejects.toThrow(
      'The selected Docker context changed.'
    );
    expect(selected.requests.map(({ path }) => path)).toEqual([
      '/info',
      '/info',
      '/containers/' + id + '/json',
    ]);
    expect(selected.sockets).toHaveLength(2);
    expect(alternate.sockets).toHaveLength(0);
  });

  it('binds lifecycle requests to the exact daemon and applies only custody labels', async () => {
    let createBody = '';
    const { endpoint, signal, requests, sockets } = await engine((request, reply) => {
      if (request.url === '/info') return json(reply, 200, { ID: daemon });
      if (request.url === '/containers/create?name=' + name) {
        request.setEncoding('utf8').on('data', (chunk: string) => (createBody += chunk));
        request.on('end', () => json(reply, 201, { Id: id }));
        return;
      }
      reply.writeHead(204).end();
    });
    const { pin, transport } = await selectDockerCustody(localDockerEngineDial(endpoint), signal);
    const connection = await transport.open(signal);
    try {
      expect(connection.daemonIdentity).toBe(pin.daemonIdentity);
      const workload = { Image: 'fixture:local', Labels: { unrelated: 'ignored' } };
      expect(await connection.create({ name, labels, workload }, signal)).toEqual({
        kind: 'applied',
        value: id,
      });
      expect(await connection.start(id, signal)).toMatchObject({ kind: 'applied' });
      await connection.stop(id, 4_900, signal);
      await connection.remove(id, signal);
    } finally {
      connection.close();
    }
    expect(JSON.parse(createBody)).toEqual({ Image: 'fixture:local', Labels: labels });
    expect(requests.map(({ method, path }) => [method, path])).toEqual([
      ['GET', '/info'],
      ['GET', '/info'],
      ['POST', '/containers/create?name=' + name],
      ['POST', '/containers/' + id + '/start'],
      ['POST', '/containers/' + id + '/stop?t=5'],
      ['DELETE', '/containers/' + id + '?force=true'],
    ]);
    expect(requests.map(({ socket }) => sockets.indexOf(socket))).toEqual([0, 1, 1, 1, 1, 1]);
  });

  it('refuses another daemon on reopen before addressing the container', async () => {
    let current = daemon;
    const { endpoint, signal, requests } = await engine((_request, reply) =>
      json(reply, 200, { ID: current })
    );
    const { transport } = await selectDockerCustody(localDockerEngineDial(endpoint), signal);
    current = 'another-fixture-daemon';
    await expect(inspect(transport, { id }, signal)).rejects.toThrow(
      'Docker daemon observation failed.'
    );
    expect(requests.map(({ path }) => path)).toEqual(['/info', '/info']);
  });

  it.each(['npipe:////./pipe/fixture', 'unix://relative.sock'])(
    'refuses an unsupported projected endpoint without opening a socket (%s)',
    async (host) => {
      const { endpoint, signal, sockets } = await engine(
        (_request, reply) => json(reply, 200, { ID: daemon }),
        host
      );
      await expect(selectDockerCustody(localDockerEngineDial(endpoint), signal)).rejects.toThrow(
        'Docker daemon observation requires a local IPC address.'
      );
      expect(sockets).toHaveLength(0);
    }
  );

  it('rejects an incomplete, refused or closed daemon identity exchange without redialing', async () => {
    let mode = 'healthy';
    const { endpoint, signal, requests, sockets } = await engine((_request, reply) => {
      if (mode === 'partial') {
        reply.writeHead(200, { 'Content-Length': 60, Connection: 'close' });
        reply.end('{"ID":"fixture-daemon-a"');
      } else if (mode === 'refused') {
        json(reply, 401, { ID: daemon });
      } else if (mode === 'closed') {
        reply.setHeader('Connection', 'close');
        json(reply, 200, { ID: daemon });
      } else {
        json(reply, 200, { ID: daemon });
      }
    });
    const { transport } = await selectDockerCustody(localDockerEngineDial(endpoint), signal);
    for (const next of ['partial', 'refused', 'closed']) {
      mode = next;
      await expect(inspect(transport, { id }, signal)).rejects.toThrow(
        'Docker daemon observation failed.'
      );
    }
    expect(requests.map(({ path }) => path)).toEqual(['/info', '/info', '/info', '/info']);
    expect(sockets).toHaveLength(4);
  });

  it('closes the exact dial on cancellation while identity is pending', async () => {
    let receive!: (socket: Socket) => void;
    const arrived = new Promise<Socket>((resolve) => {
      receive = resolve;
    });
    const { endpoint, signal, requests, sockets } = await engine((request) => {
      receive(request.socket);
    });
    const owner = new AbortController();
    const inspection = selectDockerCustody(
      localDockerEngineDial(endpoint),
      AbortSignal.any([signal, owner.signal])
    );
    const refusal = expect(inspection).rejects.toThrow('Docker daemon observation failed.');
    const socket = await arrived;
    const closed = once(socket, 'close');
    owner.abort();
    await refusal;
    await closed;
    expect(requests.map(({ path }) => path)).toEqual(['/info']);
    expect(sockets).toEqual([socket]);
  });

  it('requires exact identity and complete lifecycle fields before accepting a terminal state', async () => {
    let current: unknown = inspected('exited', { Running: true });
    const { endpoint, signal } = await engine((request, reply) => {
      if (request.url === '/info') json(reply, 200, { ID: daemon });
      else json(reply, 200, current);
    });
    const { transport } = await selectDockerCustody(localDockerEngineDial(endpoint), signal);
    const read = () => inspect(transport, { id }, signal);
    expect(await read()).toMatchObject({ state: 'transitioning' });
    current = inspected('exited', { Restarting: true });
    expect(await read()).toMatchObject({ state: 'restarting' });
    current = inspected('exited');
    expect(await read()).toMatchObject({ state: 'stopped' });
    current = inspected('exited', {}, 'b'.repeat(64));
    await expect(read()).rejects.toThrow('Docker daemon observation failed.');
    current = inspected('exited', { Running: undefined });
    await expect(read()).rejects.toThrow('Docker daemon observation failed.');
  });

  it('distinguishes exact Engine absence from a route error or partial lookup', async () => {
    let message = 'No such container: ' + id;
    const { endpoint, signal, requests } = await engine((request, reply) => {
      if (request.url === '/info') json(reply, 200, { ID: daemon });
      else json(reply, 404, { message });
    });
    const { transport } = await selectDockerCustody(localDockerEngineDial(endpoint), signal);
    const read = (key: string) => inspect(transport, { id: key }, signal);
    expect(await read(id)).toBeNull();
    message = 'Route unavailable';
    await expect(read(id)).rejects.toThrow('Docker daemon observation failed.');
    await expect(read(id.slice(0, 12))).rejects.toThrow('Docker inspection requires an exact');
    expect(requests.map(({ path }) => path)).toEqual([
      '/info',
      '/info',
      '/containers/' + id + '/json',
      '/info',
      '/containers/' + id + '/json',
      '/info',
    ]);
  });
});
