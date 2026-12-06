import { selectedDockerPlatform } from './selected-docker-platform.js';
import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Agent, request, type ClientRequestArgs } from 'node:http';
import { createConnection } from 'node:net';
import { Duplex } from 'node:stream';
import { promisify } from 'node:util';
import {
  DOCKER_REGISTRY_HELPER_ENV,
  identifyDockerSsh,
  isDockerSshAddress,
  resolveLocalDockerAddress,
  type DockerEndpointInvocation,
  type DockerLocalAddress,
  type SelectedDockerEndpoint,
} from './selected-docker-endpoint.js';

const CLI_CLOSE_GRACE_MS = 1_000;
const MAX_INFO_BYTES = 256 * 1024;
const FULL_EXEC_ID = /^[0-9a-f]{64}$/u;
const exec = promisify(execFile);

/** Make a generic Engine failure without including operator metadata. */
export function unavailable() {
  return new Error('Docker daemon observation failed.');
}

function dockerApiPrefix(version: string | undefined): string {
  if (!version) return '';
  const parsed = /^v?(\d+\.\d+)$/u.exec(version);
  if (!parsed) throw new Error('Invalid Docker API version.');
  return '/v' + parsed[1];
}

/** One pinned Engine socket and its path mapping for requests we construct. */
export interface DockerEngineAgent extends Agent {
  /** Apply the captured Docker API override to an unversioned Engine path. */
  enginePath(path: string): string;
}

/** Keep the daemon identity check and container read on one physical socket. */
class SingleSocketAgent extends Agent implements DockerEngineAgent {
  private supplied = false;

  constructor(
    private readonly socket: Duplex,
    private readonly apiPrefix: string,
    private readonly cliChannel = false
  ) {
    super({ keepAlive: true, maxSockets: 1 });
  }

  enginePath(path: string) {
    return this.apiPrefix + path;
  }

  override keepSocketAlive(socket: Duplex) {
    // The CLI owns its network connection. Node cannot set TCP keepalive on pipes.
    return this.cliChannel ? !socket.destroyed : super.keepSocketAlive(socket);
  }

  override createConnection(
    _options: ClientRequestArgs,
    callback?: (error: Error | null, stream: Duplex) => void
  ) {
    if (!this.supplied) {
      this.supplied = true;
      return this.socket;
    }
    callback?.(unavailable(), this.socket);
    return undefined;
  }
}

/** Decoded JSON, status, and framing from a complete bounded Engine response. */
export interface EngineReply {
  status: number | undefined;
  framed: boolean;
  data: unknown;
}

/** A bounded complete response with its framing and media type. */
export interface EngineBody {
  status: number | undefined;
  mediaType: string | undefined;
  framed: boolean;
  bytes: Buffer;
}

interface EngineRequest {
  method?: 'POST' | 'DELETE';
  body?: Buffer;
}

/** Read a bounded HTTP response from the already opened Engine channel. */
export function readEngineBody(
  agent: DockerEngineAgent,
  path: string,
  maxBytes: number,
  signal: AbortSignal,
  options: EngineRequest = {}
): Promise<EngineBody> {
  if (signal.aborted) return Promise.reject(unavailable());
  return new Promise((resolve, reject) => {
    const refuse = () => reject(unavailable());
    const { body, method = 'GET' } = options;
    const headers = body
      ? { 'content-type': 'application/json', 'content-length': body.length }
      : undefined;
    const requestOptions = {
      host: 'docker',
      path: agent.enginePath(path),
      method,
      agent,
      signal,
      headers,
    };
    const operation = request(requestOptions, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          refuse();
          response.destroy();
        } else chunks.push(chunk);
      });
      response.once('error', refuse);
      response.once('close', () => {
        if (!response.complete) refuse();
      });
      response.once('end', () => {
        if (!response.complete || signal.aborted || size > maxBytes) return refuse();
        resolve({
          status: response.statusCode,
          mediaType: response.headers['content-type']?.split(';')[0],
          framed:
            response.headers['content-length'] !== undefined ||
            response.headers['transfer-encoding']?.split(',').at(-1)?.trim().toLowerCase() ===
              'chunked',
          bytes: Buffer.concat(chunks, size),
        });
      });
    });
    operation.once('error', refuse);
    operation.once('upgrade', (_response, channel) => {
      channel.destroy();
      refuse();
    });
    operation.end(body);
  });
}

/** Read a bounded JSON response from the already opened Engine channel. */
export async function readEngine(
  agent: DockerEngineAgent,
  path: string,
  maxBytes: number,
  signal: AbortSignal,
  options?: EngineRequest
): Promise<EngineReply> {
  const { status, framed, bytes } = await readEngineBody(agent, path, maxBytes, signal, options);
  try {
    const data: unknown = JSON.parse(bytes.toString('utf8'));
    return { status, framed, data };
  } catch {
    throw unavailable();
  }
}

/** One physical Engine channel. An operation never silently reconnects it. */
export interface DockerEngineChannel {
  readonly agent: DockerEngineAgent;
  readonly closed: Promise<void>;
  close(): void;
}

/** Reopen the same selected endpoint. Each transport provides its own endpoint identity. */
export type DockerEngineDial = (
  signal: AbortSignal
) => Promise<DockerEngineChannel & { readonly endpointIdentity: string }>;

function openLocalSocket({ host, path }: DockerLocalAddress, apiPrefix: string) {
  const socket = createConnection(path);
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  const agent = new SingleSocketAgent(socket, apiPrefix);
  // The request observes transport errors through the agent. An idle socket can also fail.
  socket.on('error', () => {});
  const close = () => {
    agent.destroy();
    socket.destroy();
  };
  return { agent, close, closed, endpointIdentity: host };
}

function openCliEngineChannel(
  invocation: DockerEndpointInvocation,
  signal: AbortSignal
): DockerEngineChannel {
  signal.throwIfAborted();
  // dial-stdio forwards HTTP bytes without adding the CLI's API override.
  const apiPrefix = dockerApiPrefix(invocation.env.DOCKER_API_VERSION);
  const child = spawn(invocation.executable, [...invocation.selectorArgs, 'system', 'dial-stdio'], {
    cwd: invocation.cwd,
    env: invocation.env,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const channel = Object.assign(Duplex.from({ readable: child.stdout, writable: child.stdin }), {
    ref: () => child.ref(),
  });
  const agent = new SingleSocketAgent(channel, apiPrefix, true);
  let closing = false;
  let escalate: NodeJS.Timeout | undefined;
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => {
      clearTimeout(escalate);
      signal.removeEventListener('abort', close);
      resolve();
    })
  );

  function close() {
    if (closing) return;
    closing = true;
    agent.destroy();
    channel.destroy();
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    child.kill();
    escalate = setTimeout(() => child.kill('SIGKILL'), CLI_CLOSE_GRACE_MS);
    escalate.unref();
  }

  child.once('error', () => channel.destroy(unavailable()));
  channel.on('error', () => {});
  channel.once('close', close);
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) close();
  return { agent, close, closed };
}

/** Bind local direct sockets to the selected endpoint. */
export function localDockerEngineDial(
  endpoint: Pick<SelectedDockerEndpoint, 'apiVersion' | 'useLocalAddress'>
): DockerEngineDial {
  return async (signal) => {
    const apiPrefix = dockerApiPrefix(endpoint.apiVersion);
    return endpoint.useLocalAddress(signal, (address) => openLocalSocket(address, apiPrefix));
  };
}

/** Inputs to reopen one explicit selected CLI connection in the independent guardian. */
export interface DockerCliEnginePlan {
  readonly executable: string;
  readonly executableIdentity: string;
  readonly cwd: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly registryEnv?: Readonly<NodeJS.ProcessEnv>;
  readonly engineHost: string;
  readonly platform?: string;
  readonly sshHelperIdentity?: string;
  readonly tls?: {
    readonly directory: string;
    readonly files: readonly (string | null)[];
  };
}

async function fileIdentity(path: string): Promise<string> {
  const identity = await stat(path, { bigint: true });
  if (!identity.isFile()) throw unavailable();
  const { dev, ino, size, mtimeNs, ctimeNs } = identity;
  return [dev, ino, size, mtimeNs, ctimeNs].join(':');
}

const TLS_FILES = ['ca.pem', 'cert.pem', 'key.pem'] as const;

async function tlsFileIdentities(directory: string): Promise<(string | null)[]> {
  return Promise.all(
    TLS_FILES.map(async (name) => {
      try {
        return await fileIdentity(join(directory, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw unavailable();
      }
    })
  );
}

const CLI_CONNECTION_ENV = [
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'SYSTEMROOT',
  'WINDIR',
  'TMPDIR',
  'TEMP',
  'TMP',
  'DOCKER_CONFIG',
  'DOCKER_API_VERSION',
  'DOCKER_DEFAULT_PLATFORM',
] as const;
const CLI_TLS_ENV = [
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
] as const;

/** Capture the explicit address and the connection inputs without reading credential bytes. */
export async function captureDockerCliEnginePlan(
  endpoint: SelectedDockerEndpoint,
  signal: AbortSignal
): Promise<DockerCliEnginePlan> {
  async function capture(
    { executable, cwd, env, selectorArgs }: DockerEndpointInvocation,
    host: string,
    tlsDirectory?: string
  ): Promise<DockerCliEnginePlan> {
    const executableIdentity = await fileIdentity(executable);
    const platform = await selectedDockerPlatform({ executable, cwd, env, selectorArgs }, signal);
    const files = tlsDirectory ? await tlsFileIdentities(tlsDirectory) : undefined;
    if (files && (files.every((file) => file === null) || Boolean(files[1]) !== Boolean(files[2])))
      throw unavailable();
    const sshHelperIdentity = isDockerSshAddress(host)
      ? await identifyDockerSsh(cwd, env, signal)
      : undefined;
    signal.throwIfAborted();
    const names = [...CLI_CONNECTION_ENV, ...(tlsDirectory ? CLI_TLS_ENV : [])];
    const connectionEnv = Object.fromEntries(names.map((name) => [name, env[name]]));
    if (sshHelperIdentity) connectionEnv.SSH_AUTH_SOCK = env.SSH_AUTH_SOCK;
    return {
      executable,
      executableIdentity,
      cwd,
      env: connectionEnv,
      registryEnv: Object.fromEntries(DOCKER_REGISTRY_HELPER_ENV.map((name) => [name, env[name]])),
      engineHost: host,
      ...(platform ? { platform } : {}),
      ...(sshHelperIdentity ? { sshHelperIdentity } : {}),
      ...(tlsDirectory && files ? { tls: { directory: tlsDirectory, files } } : {}),
    };
  }

  return endpoint.useCliAddress
    ? endpoint.useCliAddress(signal, capture)
    : endpoint.useLocalAddress(signal, ({ host }) =>
        endpoint.use(signal, (invocation) => capture(invocation, host))
      );
}

/** Check the selected executable again immediately before opening an owned CLI process. */
export async function checkDockerExecutable(plan: DockerCliEnginePlan): Promise<void> {
  if (
    !isAbsolute(plan.executable) ||
    (await fileIdentity(plan.executable)) !== plan.executableIdentity
  )
    throw unavailable();
}

async function pinnedDockerInvocation(
  plan: DockerCliEnginePlan,
  signal: AbortSignal
): Promise<DockerEndpointInvocation> {
  const { executable, cwd, env, engineHost, tls, sshHelperIdentity } = plan;
  signal.throwIfAborted();
  try {
    const validHost = tls
      ? !sshHelperIdentity && engineHost.startsWith('tcp://') && isAbsolute(tls.directory)
      : sshHelperIdentity
        ? isDockerSshAddress(engineHost)
        : resolveLocalDockerAddress(engineHost) !== undefined;
    if (!validHost) throw unavailable();
    await checkDockerExecutable(plan);
    if (tls) {
      const current = await tlsFileIdentities(tls.directory);
      if (current.some((file, index) => file !== tls.files[index])) throw unavailable();
    }
    if (sshHelperIdentity && (await identifyDockerSsh(cwd, env, signal)) !== sshHelperIdentity)
      throw unavailable();
  } catch {
    signal.throwIfAborted();
    throw unavailable();
  }
  return {
    executable,
    cwd,
    env: tls ? { ...env, DOCKER_TLS_VERIFY: '1', DOCKER_CERT_PATH: tls.directory } : env,
    selectorArgs: ['--host=' + engineHost],
  };
}

/** Resolve the stock CLI's negotiated API once for the lifetime of the selected plan. */
export async function pinDockerCliApiVersion(
  plan: DockerCliEnginePlan,
  signal: AbortSignal
): Promise<DockerCliEnginePlan> {
  signal.throwIfAborted();
  if (dockerApiPrefix(plan.env.DOCKER_API_VERSION)) return plan;
  const { executable, cwd, env, selectorArgs } = await pinnedDockerInvocation(plan, signal);
  try {
    const { stdout } = await exec(
      executable,
      [...selectorArgs, 'version', '--format', '{{.Client.APIVersion}}'],
      {
        cwd,
        env,
        signal,
        maxBuffer: 1_024,
        windowsHide: true,
      }
    );
    const version = stdout.trim();
    if (!dockerApiPrefix(version)) throw unavailable();
    signal.throwIfAborted();
    return Object.freeze({
      ...plan,
      env: Object.freeze({ ...plan.env, DOCKER_API_VERSION: version }),
    });
  } catch {
    signal.throwIfAborted();
    throw unavailable();
  }
}

/** Reopen the same host with the captured CLI and connection inputs. */
export function pinnedDockerCliEngineDial(plan: DockerCliEnginePlan): DockerEngineDial {
  return async (signal) => {
    const invocation = await pinnedDockerInvocation(plan, signal);
    const channel = openCliEngineChannel(invocation, signal);
    return { ...channel, endpointIdentity: plan.engineHost };
  };
}

/** Close the exact selected channel after the operation. */
export async function withSelectedEngine<T>(
  dial: DockerEngineDial,
  signal: AbortSignal,
  use: (channel: Awaited<ReturnType<DockerEngineDial>>) => Promise<T>
): Promise<T> {
  const channel = await dial(signal);
  try {
    return await use(channel);
  } finally {
    channel.close();
    await channel.closed;
  }
}

/** Narrow untrusted Engine JSON without assuming a specific reply shape. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>;
}

/** Read the daemon identity from the same channel as the operation. */
export async function readDaemonId(agent: DockerEngineAgent, signal: AbortSignal): Promise<string> {
  const reply = await readEngine(agent, '/info', MAX_INFO_BYTES, signal);
  const id = asRecord(reply.data)?.ID;
  if (reply.status !== 200 || typeof id !== 'string' || !id.trim()) throw unavailable();
  return id;
}

/** Require the selected Engine identity on the current channel. */
export async function confirmDaemon(
  agent: DockerEngineAgent,
  daemonId: string,
  signal: AbortSignal
): Promise<void> {
  if ((await readDaemonId(agent, signal)) !== daemonId)
    throw new Error('The selected Docker daemon changed.');
}

/** Attach the already created relay to its existing physical Engine channel. */
export function attachEngineRelay(
  agent: DockerEngineAgent,
  execId: string,
  signal: AbortSignal
): Promise<Duplex> {
  if (!FULL_EXEC_ID.test(execId) || signal.aborted) return Promise.reject(unavailable());
  const body = Buffer.from(JSON.stringify({ Detach: false, Tty: false }));
  const options = {
    host: 'docker',
    path: agent.enginePath('/exec/' + execId + '/start'),
    method: 'POST',
    agent,
    signal,
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'tcp',
      'Content-Type': 'application/json',
      'Content-Length': body.length,
    },
  };
  return new Promise((resolve, reject) => {
    const refuse = () => reject(unavailable());
    const operation = request(options, (response) => {
      response.destroy();
      refuse();
    });
    operation.once('error', refuse);
    operation.once('upgrade', (response, channel, head) => {
      const mediaType = response.headers['content-type']?.split(';')[0];
      if (
        signal.aborted ||
        response.statusCode !== 101 ||
        response.headers.upgrade?.toLowerCase() !== 'tcp' ||
        (mediaType !== 'application/vnd.docker.multiplexed-stream' &&
          mediaType !== 'application/vnd.docker.raw-stream')
      ) {
        channel.destroy();
        refuse();
        return;
      }
      channel.pause();
      if (head.length > 0) channel.unshift(head);
      resolve(channel);
    });
    operation.end(body);
  });
}
