import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import {
  createServer,
  request,
  type Agent,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { DockerDaemonPin, SelectedDockerCustodyOptions } from './selected-docker-custody.js';
import type { LocalDockerWorkload } from './selected-docker-engine-read.js';
import {
  checkDockerExecutable,
  confirmDaemon,
  pinnedDockerCliEngineDial,
  unavailable,
  withSelectedEngine,
  type DockerCliEnginePlan,
} from './selected-docker-engine-wire.js';

// The CLI validates Docker reference syntax. Match its normalized repository and
// single tag (or digest) independently before admitting any Engine mutation.
function targetOf(image: string) {
  const parts = /^([a-z0-9][a-z0-9._:/-]*?)(?::(\w[\w.-]*))?(?:@(sha256:[a-f0-9]{64}))?$/u.exec(
    image
  );
  if (!parts || /^(?:sha256:)?[a-f0-9]{64}$/u.test(image)) throw unavailable();
  const name = parts[1]!;
  const slash = name.indexOf('/');
  const first = name.slice(0, slash);
  const qualified = slash >= 0 && (first === 'localhost' || /[.:]/u.test(first));
  const registry = qualified && first !== 'index.docker.io' ? first : 'docker.io';
  const repository = qualified ? name.slice(slash + 1) : name;
  if (
    repository.includes(':') ||
    repository.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw unavailable();
  const library = registry === 'docker.io' && !repository.includes('/') ? 'library/' : '';
  return { name: registry + '/' + library + repository, tag: parts[3] ?? parts[2] ?? 'latest' };
}

function pullPath(url: string, target: ReturnType<typeof targetOf>, platform?: string) {
  const parts = /^(\/(?:v1\.\d+\/)?images\/create)\?([^#]+)$/u.exec(url);
  if (!parts) throw unavailable();
  const query = new URLSearchParams(parts[2]);
  const name = query.get('fromImage');
  if (
    query.size !== (platform ? 3 : 2) ||
    query.get('platform') !== (platform ?? null) ||
    !name ||
    query.get('tag') !== target.tag
  )
    throw unavailable();
  // Older clients may send a familiar name. Only a bare repository is allowed here.
  if (
    name.includes('@') ||
    name.lastIndexOf(':') > name.lastIndexOf('/') ||
    targetOf(name).name !== target.name
  )
    throw unavailable();
  return (
    parts[1] +
    '?' +
    new URLSearchParams({
      fromImage: target.name,
      tag: target.tag,
      ...(platform ? { platform } : {}),
    })
  );
}

async function forward(
  agent: Agent,
  input: IncomingMessage,
  output: ServerResponse,
  path: string,
  signal: AbortSignal
) {
  const pull = input.method === 'POST';
  const auth = input.headersDistinct['x-registry-auth'] ?? [];
  if (auth.length > 1) throw unavailable();
  const upstream = request({
    host: 'docker',
    agent,
    signal,
    method: input.method,
    path,
    headers: pull && auth.length ? { 'X-Registry-Auth': auth[0] } : {},
  });
  upstream.on('error', () => output.destroy());
  upstream.once('upgrade', (_response, socket) => {
    socket.destroy();
    output.destroy();
  });
  upstream.end();
  const [response] = (await once(upstream, 'response', { signal })) as [IncomingMessage];
  const { headers } = response;
  if (
    response.statusCode !== 200 ||
    (pull &&
      (headers['content-type']?.split(';')[0] !== 'application/json' ||
        (!headers['content-length'] && headers['transfer-encoding']?.toLowerCase() !== 'chunked')))
  )
    throw unavailable();
  const passthrough = pull
    ? ['content-type']
    : ['api-version', 'ostype', 'docker-experimental', 'builder-version'];
  for (const key of passthrough) {
    const value = headers[key];
    if (typeof value === 'string') output.setHeader(key, value);
  }
  let received = false;
  response.once('data', () => {
    received = true;
  });
  // Docker CLI interprets streamed progress/error objects. Keep its backpressure
  // and require both a complete framed transfer and a successful CLI close.
  await pipeline(response, output, { signal });
  if (!response.complete || (pull && !received)) throw unavailable();
}

/**
 * Interrupt on owner loss and join every accepted pull stream. Callers handing off
 * inherited streams must stop admitting new peers before close and finish all
 * outstanding handoffs before the last stream closes.
 *
 * @internal Exported for testing.
 */
export function ownPullServer(server: Server, signal: AbortSignal): () => Promise<void> {
  // closeAllConnections only tracks sockets accepted by a listening HTTP server.
  const streams = new Map<Socket, Promise<void>>();
  let closing = false;
  function track(socket: Socket) {
    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => {
        streams.delete(socket);
        resolve();
      });
    });
    streams.set(socket, closed);
    if (closing || signal.aborted) socket.destroy();
  }
  function interrupt() {
    for (const socket of streams.keys()) socket.destroy();
  }
  server.on('connection', track);
  signal.addEventListener('abort', interrupt, { once: true });
  return async () => {
    closing = true;
    const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
    interrupt();
    await stopped;
    while (streams.size) await Promise.all(streams.values());
    server.off('connection', track);
    signal.removeEventListener('abort', interrupt);
  };
}

async function runPull(
  plan: DockerCliEnginePlan,
  socket: string,
  image: string,
  signal: AbortSignal
) {
  await checkDockerExecutable(plan);
  signal.throwIfAborted();
  const child = spawn(
    plan.executable,
    ['--host=unix://' + socket, 'image', 'pull', '--quiet', '--', image],
    {
      cwd: plan.cwd,
      env: { ...plan.env, ...plan.registryEnv },
      stdio: 'ignore',
      signal,
      killSignal: 'SIGKILL',
    }
  );
  let failed = false;
  child.once('error', () => {
    failed = true;
  });
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
  if (failed || code !== 0) throw unavailable();
}

async function relayPull(
  plan: DockerCliEnginePlan,
  pin: DockerDaemonPin,
  image: string,
  owner: AbortSignal
) {
  // A Windows listener still needs a proven owner-private pipe.
  if (process.platform === 'win32' || plan.engineHost !== pin.endpointIdentity) throw unavailable();
  owner.throwIfAborted();
  const target = targetOf(image);
  const dial = pinnedDockerCliEngineDial(plan);
  const failed = new AbortController();
  const signal = AbortSignal.any([owner, failed.signal]);
  let pings = 0;
  let sent = false;
  let complete = false;
  const pending: Promise<void>[] = [];

  async function serve(input: IncomingMessage, output: ServerResponse) {
    signal.throwIfAborted();
    if (
      sent ||
      input.headers['transfer-encoding'] ||
      (input.headers['content-length'] ?? '0') !== '0'
    )
      throw unavailable();
    const url = input.url ?? '';
    const pull = input.method === 'POST';
    let path: string;
    if (pull) {
      path = pullPath(url, target, plan.platform);
      sent = true;
    } else {
      if (
        ++pings > 2 ||
        (input.method !== 'HEAD' && input.method !== 'GET') ||
        !/^\/(?:v1\.\d+\/)?_ping$/u.test(url)
      )
        throw unavailable();
      path = url;
    }
    // A helper can take time. Open only when the request arrives and check
    // both identities on the exact socket that will carry it.
    await withSelectedEngine(dial, signal, async ({ agent, endpointIdentity }) => {
      if (endpointIdentity !== pin.endpointIdentity) throw unavailable();
      await confirmDaemon(agent, pin.daemonIdentity, signal);
      signal.throwIfAborted();
      await forward(agent, input, output, path, signal);
      if (pull) complete = true;
    });
  }

  const server = createServer((input, output) => {
    output.once('close', () => {
      if (!output.writableFinished) failed.abort();
    });
    pending.push(
      serve(input, output).catch(() => {
        failed.abort();
        output.destroy();
      })
    );
  });
  server.on('error', () => failed.abort());
  server.on('clientError', (_error, socket) => {
    failed.abort();
    socket.destroy();
  });
  const dir = await mkdtemp(join(tmpdir(), 'dkr-'));
  const socket = join(dir, 'p');
  const closeServer = ownPullServer(server, signal);
  try {
    server.listen(socket);
    await once(server, 'listening');
    await runPull(plan, socket, image, signal);
    await Promise.all(pending);
    signal.throwIfAborted();
    if (!complete) throw unavailable();
  } finally {
    failed.abort();
    await Promise.all([closeServer(), ...pending]);
    await rmdir(dir);
  }
}

/** Recover a selected direct launch only at custody's definitive missing-image boundary. */
export function recoverSelectedImage(
  plan: DockerCliEnginePlan
): NonNullable<SelectedDockerCustodyOptions<LocalDockerWorkload>['recoverMissingImage']> {
  return (connection, workload, signal) => {
    const { endpointIdentity, daemonIdentity } = connection;
    connection.close();
    return relayPull(plan, { endpointIdentity, daemonIdentity }, workload.Image, signal);
  };
}
