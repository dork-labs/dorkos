import { execFile } from 'node:child_process';
import { constants, type BigIntStats } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const INSPECT_TIMEOUT_MS = 10_000;
const MAX_PROJECTION_BYTES = 4_096;
const PROJECTION =
  '[{{json .Name}},{{json .Endpoints.docker.Host}},{{json .Endpoints.docker.SkipTLSVerify}}]';
const INSPECT_ARGS = ['context', 'inspect', '--format', PROJECTION];
const TLS_STORAGE_ARGS = [
  'context',
  'inspect',
  '--format',
  '[{{json .Name}},{{json .Endpoints.docker.Host}},{{json .Endpoints.docker.SkipTLSVerify}},{{json .Storage.TLSPath}},{{json (index .TLSMaterial "docker")}}]',
];

/** Host settings used by Docker's configured Secret Service and password-store helpers. */
export const DOCKER_REGISTRY_HELPER_ENV = [
  'DBUS_SESSION_BUS_ADDRESS',
  'GNUPGHOME',
  'GPG_TTY',
  'PASSWORD_STORE_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_RUNTIME_DIR',
] as const;

const CONNECTION_ENV = new Set([
  ...DOCKER_REGISTRY_HELPER_ENV,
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
  'USER',
  'USERNAME',
  'LOGNAME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'DOCKER_CONFIG',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_TLS',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'DOCKER_API_VERSION',
  'DOCKER_DEFAULT_PLATFORM',
  'SSH_AUTH_SOCK',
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
]);

/** Process inputs for one invocation of the selected Docker CLI. */
export interface DockerEndpointInvocation {
  readonly executable: string;
  readonly cwd: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly selectorArgs: readonly string[];
}

type Inspect = (
  invocation: DockerEndpointInvocation,
  args: readonly string[],
  signal: AbortSignal
) => Promise<string>;

/** The already admitted environment and working directory from which Docker is selected. */
export interface DockerEndpointOptions {
  readonly cwd: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly signal: AbortSignal;
  /** Subprocess seam for exercising selection without a running Docker daemon. */
  readonly inspect?: Inspect;
}

/** A pinned CLI selector. A subsequent connection still needs its own daemon identity proof. */
export interface SelectedDockerEndpoint {
  /** Explicit API override captured with the original selector. */
  readonly apiVersion?: string;
  use<T>(signal: AbortSignal, launch: (invocation: DockerEndpointInvocation) => T): Promise<T>;
  /** Recheck the context and pass precisely the originally selected local address. */
  useLocalAddress<T>(signal: AbortSignal, read: (address: DockerLocalAddress) => T): Promise<T>;
  /** Capture an explicit CLI address with the selected TLS directory, when the context has one. */
  useCliAddress?<T>(
    signal: AbortSignal,
    read: (invocation: DockerEndpointInvocation, host: string, tlsDirectory?: string) => T
  ): Promise<Awaited<T>>;
}

/** Identify an SSH address that leaves credentials in the operator's SSH setup. */
export function isDockerSshAddress(host: string): boolean {
  if (!host.startsWith('ssh://') || !isProjectionField(host) || /[?#]/u.test(host)) return false;
  const address = URL.parse(host);
  return (
    address?.protocol === 'ssh:' &&
    address.hostname.length > 0 &&
    !address.password &&
    !/^ssh:\/\/[^/]*:[^/]*@/u.test(host)
  );
}

/** One Docker host spelling and its corresponding local Node IPC path. */
export interface DockerLocalAddress {
  readonly host: string;
  readonly path: string;
}

/** Recognize only local Unix sockets and Windows named pipes on their own platforms. */
export function resolveLocalDockerAddress(
  host: string,
  platform: NodeJS.Platform = process.platform
): DockerLocalAddress | undefined {
  if (!isProjectionField(host)) return;
  if (platform !== 'win32') {
    if (host.startsWith('unix:///'))
      return Object.freeze({ host, path: host.slice('unix://'.length) });
    return;
  }
  const name = /^npipe:\/\/\/\/\.\/pipe\/([^/\\]+)$/iu.exec(host)?.[1];
  if (name && name !== '.' && name !== '..')
    return Object.freeze({ host, path: '\\\\.\\pipe\\' + name });
}

interface ContextProjection {
  name: string;
  host: string;
  skipTlsVerify: boolean;
}

interface Executable {
  path: string;
  stat: BigIntStats;
}

function connectionEnvironment(source: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(source).sort()) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    const value = source[key];
    if (CONNECTION_ENV.has(name) && value !== undefined && !Object.hasOwn(env, name))
      env[name] = value;
  }
  return env;
}

async function resolveExecutable(
  cwd: string,
  env: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal,
  command: 'docker' | 'ssh' = 'docker'
): Promise<Executable> {
  const windows = process.platform === 'win32';
  const search = env.PATH ?? (windows ? undefined : '/usr/bin:/bin');
  for (const entry of search?.split(delimiter) ?? []) {
    signal.throwIfAborted();
    try {
      const path = await realpath(resolve(cwd, entry, windows ? command + '.exe' : command));
      const identity = await stat(path, { bigint: true });
      if (!identity.isFile()) continue;
      await access(path, constants.X_OK);
      signal.throwIfAborted();
      return { path, stat: identity };
    } catch {
      signal.throwIfAborted();
    }
  }
  throw new Error(
    command === 'docker'
      ? 'The Docker CLI executable is unavailable.'
      : 'The selected SSH executable is unavailable.'
  );
}

/** Identify the configured SSH helper on the same search path as the Docker CLI. */
export async function identifyDockerSsh(
  cwd: string,
  env: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal
): Promise<string> {
  const { path, stat } = await resolveExecutable(cwd, env, signal, 'ssh');
  return JSON.stringify(
    [path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)
  );
}

async function assertExecutable(executable: Executable) {
  try {
    const current = await stat(executable.path, { bigint: true });
    const previous = executable.stat;
    if (
      current.isFile() &&
      current.dev === previous.dev &&
      current.ino === previous.ino &&
      current.size === previous.size &&
      current.mtimeNs === previous.mtimeNs &&
      current.ctimeNs === previous.ctimeNs
    ) {
      await access(executable.path, constants.X_OK);
      return;
    }
  } catch {
    // A vanished or unusable executable is a changed selection.
  }
  throw new Error('The selected Docker CLI executable changed.');
}

const inspectContext: Inspect = async ({ executable, cwd, env }, args, signal) => {
  const result = await exec(executable, args, {
    cwd,
    env,
    signal,
    windowsHide: true,
    maxBuffer: MAX_PROJECTION_BYTES,
    timeout: INSPECT_TIMEOUT_MS,
  });
  return result.stdout;
};

function isProjectionField(value: unknown): value is string {
  return typeof value === 'string' && /^[^\p{Cc}]+$/u.test(value);
}

async function inspectProjection(
  inspect: Inspect,
  invocation: DockerEndpointInvocation,
  signal: AbortSignal
): Promise<ContextProjection> {
  try {
    signal.throwIfAborted();
    const output = await inspect(invocation, [...invocation.selectorArgs, ...INSPECT_ARGS], signal);
    signal.throwIfAborted();
    if (Buffer.byteLength(output) <= MAX_PROJECTION_BYTES) {
      const parsed: unknown = JSON.parse(output);
      if (
        Array.isArray(parsed) &&
        parsed.length === 3 &&
        isProjectionField(parsed[0]) &&
        isProjectionField(parsed[1]) &&
        typeof parsed[2] === 'boolean'
      )
        return { name: parsed[0], host: parsed[1], skipTlsVerify: parsed[2] };
    }
  } catch {
    signal.throwIfAborted();
    // CLI errors and output can contain operator context data.
  }
  throw new Error('The Docker CLI could not resolve its context.');
}

async function selectedTlsDirectory(
  chosen: ContextProjection,
  pinned: DockerEndpointInvocation,
  inspect: Inspect,
  signal: AbortSignal
): Promise<string> {
  const { host, name, skipTlsVerify } = chosen;
  if (!host.startsWith('tcp://') || skipTlsVerify)
    throw new Error('The selected Docker context requires an authenticated Engine connection.');
  if (name === 'default') {
    const { env, cwd } = pinned;
    const home = env.HOME ?? env.USERPROFILE;
    const directory = env.DOCKER_CERT_PATH ?? env.DOCKER_CONFIG ?? (home && join(home, '.docker'));
    if (!env.DOCKER_TLS_VERIFY || !directory)
      throw new Error('The selected Docker context requires verified TLS.');
    return resolve(cwd, directory);
  }
  try {
    const output = await inspect(pinned, [...pinned.selectorArgs, ...TLS_STORAGE_ARGS], signal);
    signal.throwIfAborted();
    const result: unknown = JSON.parse(output);
    if (
      Buffer.byteLength(output) <= MAX_PROJECTION_BYTES &&
      Array.isArray(result) &&
      result.length === 5 &&
      result[0] === name &&
      result[1] === host &&
      result[2] === false &&
      isProjectionField(result[3]) &&
      isAbsolute(result[3]) &&
      Array.isArray(result[4]) &&
      result[4].length > 0 &&
      result[4].every(
        (entry: unknown) => entry === 'ca.pem' || entry === 'cert.pem' || entry === 'key.pem'
      )
    )
      return join(result[3], 'docker');
  } catch {
    signal.throwIfAborted();
    // A CLI diagnostic can include private TLS storage information.
  }
  throw new Error('The selected Docker context could not establish its TLS storage.');
}

/** Resolve the effective context through Docker itself, then inspect only that pinned context. */
export async function selectDockerEndpoint({
  cwd,
  env,
  signal,
  inspect = inspectContext,
}: DockerEndpointOptions): Promise<SelectedDockerEndpoint> {
  signal.throwIfAborted();
  const projectedEnv = Object.freeze(connectionEnvironment(env));
  const directory = await realpath(cwd);
  const executable = await resolveExecutable(directory, projectedEnv, signal);
  const ambient: DockerEndpointInvocation = {
    executable: executable.path,
    cwd: directory,
    env: projectedEnv,
    selectorArgs: [],
  };
  const chosen = await inspectProjection(inspect, ambient, signal);
  await assertExecutable(executable);
  signal.throwIfAborted();
  const pinned: DockerEndpointInvocation = Object.freeze({
    ...ambient,
    // The default context derives its endpoint from the host environment. A
    // named context keeps the CLI's own context-based TLS and SSH settings.
    env:
      chosen.name === 'default'
        ? Object.freeze({ ...projectedEnv, DOCKER_HOST: chosen.host })
        : projectedEnv,
    selectorArgs: Object.freeze(['--context=' + chosen.name]),
  });
  const local = resolveLocalDockerAddress(chosen.host);

  async function useConfirmedSelection<T>(owner: AbortSignal, use: () => T): Promise<T> {
    owner.throwIfAborted();
    await assertExecutable(executable);
    const observed = await inspectProjection(inspect, pinned, owner);
    if (
      observed.name !== chosen.name ||
      observed.host !== chosen.host ||
      observed.skipTlsVerify !== chosen.skipTlsVerify
    )
      throw new Error('The selected Docker context changed.');
    await assertExecutable(executable);
    owner.throwIfAborted();
    return use();
  }

  return Object.freeze({
    apiVersion: projectedEnv.DOCKER_API_VERSION,
    use<T>(owner: AbortSignal, launch: (invocation: DockerEndpointInvocation) => T) {
      return useConfirmedSelection(owner, () => launch(pinned));
    },
    async useLocalAddress<T>(owner: AbortSignal, read: (address: DockerLocalAddress) => T) {
      if (!local) throw new Error('Docker daemon observation requires a local IPC address.');
      return useConfirmedSelection(owner, () => read(local));
    },
    async useCliAddress<T>(
      owner: AbortSignal,
      read: (invocation: DockerEndpointInvocation, host: string, tlsDirectory?: string) => T
    ): Promise<Awaited<T>> {
      const result = await useConfirmedSelection(owner, async () => {
        const tls =
          local || isDockerSshAddress(chosen.host)
            ? undefined
            : await selectedTlsDirectory(chosen, pinned, inspect, owner);
        if (tls) await assertExecutable(executable);
        owner.throwIfAborted();
        return read(pinned, chosen.host, tls);
      });
      return result;
    },
  });
}

/** Select Docker from this process's working directory and CLI configuration. */
export function selectCurrentDockerEndpoint(
  signal: AbortSignal,
  select = selectDockerEndpoint
): Promise<SelectedDockerEndpoint> {
  // eslint-disable-next-line no-restricted-syntax -- Docker CLI selection uses the operator's connection environment.
  const env = process.env;
  return select({ cwd: process.cwd(), env, signal });
}
