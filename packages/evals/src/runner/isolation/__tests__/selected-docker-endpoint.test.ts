import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import process from 'node:process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  isDockerSshAddress,
  resolveLocalDockerAddress,
  selectDockerEndpoint,
  type DockerEndpointInvocation,
  type DockerEndpointOptions,
} from '../selected-docker-endpoint.js';
import {
  captureDockerCliEnginePlan,
  pinnedDockerCliEngineDial,
} from '../selected-docker-engine-wire.js';

type Inspect = NonNullable<DockerEndpointOptions['inspect']>;
const socket = 'unix:///fixture/docker.sock';

it('keeps an exact IPC address local to its own platform and rejects a remote pipe', () => {
  const pipe = 'npipe:////./pipe/docker_engine';
  expect(resolveLocalDockerAddress(pipe, 'win32')).toEqual({
    host: pipe,
    path: String.raw`\\.\pipe\docker_engine`,
  });
  expect(resolveLocalDockerAddress(pipe, 'darwin')).toBeUndefined();
  expect(resolveLocalDockerAddress(socket, 'win32')).toBeUndefined();
  expect(resolveLocalDockerAddress(socket, 'linux')).toEqual({
    host: socket,
    path: '/fixture/docker.sock',
  });
  expect(
    resolveLocalDockerAddress('npipe:////other-host/pipe/docker_engine', 'win32')
  ).toBeUndefined();
  expect(resolveLocalDockerAddress('npipe:////./pipe/..', 'win32')).toBeUndefined();
});

const cliName = process.platform === 'win32' ? 'docker.exe' : 'docker';
const startup = () => new AbortController().signal;
let root: string;
let cli: string;
let otherBin: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'selected-docker-endpoint-')));
  const bin = join(root, 'installed bin');
  otherBin = join(root, 'other bin');
  await Promise.all([mkdir(bin), mkdir(otherBin)]);
  cli = join(bin, cliName);
  await writeFile(cli, 'fixture', { mode: 0o700 });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function selectorEnv(options: Record<string, string> = {}): Record<string, string> {
  return { PATH: 'missing' + delimiter + 'installed bin', ...options };
}

function fixtureInspect(name = 'fixture', host = socket, skipTlsVerify = false) {
  return vi.fn<Inspect>(async () => JSON.stringify([name, host, skipTlsVerify]));
}

async function select(inspect: Inspect, env = selectorEnv()) {
  return selectDockerEndpoint({ cwd: root, env, signal: startup(), inspect });
}

it('refuses TLS material when its projection no longer describes the selected host', async () => {
  const host = 'tcp://fixture.example.test:2376';
  const inspect = vi.fn<Inspect>(async (_invocation, args) =>
    args.at(-1)?.includes('TLSPath')
      ? JSON.stringify(['fixture', 'tcp://another.example.test:2376', false, root, ['ca.pem']])
      : JSON.stringify(['fixture', host, false])
  );
  const selection = await select(inspect);
  const read = vi.fn();
  expect(selection.useCliAddress).toBeDefined();
  await expect(selection.useCliAddress!(startup(), read)).rejects.toThrow(
    'The selected Docker context could not establish its TLS storage.'
  );
  expect(read).not.toHaveBeenCalled();
});

it('keeps an eligible SSH address and configured helper while refusing a helper replacement', async () => {
  const installedSsh = join(
    root,
    'installed bin',
    process.platform === 'win32' ? 'ssh.exe' : 'ssh'
  );
  await writeFile(installedSsh, 'configured fixture helper', { mode: 0o700 });
  const host = 'ssh://worker@[::1]:2222/run/fixture.sock';
  const inspect = fixtureInspect('fixture', host);
  const selection = await select(
    inspect,
    selectorEnv({ SSH_AUTH_SOCK: '/fixture/agent.sock', DOCKER_AUTH_CONFIG: 'unused' })
  );
  const plan = await captureDockerCliEnginePlan(selection, startup());
  expect(plan).toMatchObject({ engineHost: host, env: { SSH_AUTH_SOCK: '/fixture/agent.sock' } });
  expect(plan.env).not.toHaveProperty('DOCKER_AUTH_CONFIG');
  expect(plan.tls).toBeUndefined();
  expect(inspect).toHaveBeenCalledTimes(2);

  await writeFile(installedSsh, 'different fixture helper', { mode: 0o700 });
  await expect(pinnedDockerCliEngineDial(plan)(startup())).rejects.toThrow(
    'Docker daemon observation failed.'
  );
});

it.each([
  'ssh:///fixture.sock',
  'ssh://fixture.invalid#fragment',
  'ssh://fixture.invalid?setting=value',
  'ssh://worker:@fixture.invalid',
])('declines an SSH address Docker cannot use safely (%s)', (host) => {
  expect(isDockerSshAddress(host)).toBe(false);
});

it('pins the CLI and the context the CLI reported, ignoring later ambient changes', async () => {
  const env = selectorEnv({
    DOCKER_CONTEXT: 'ambient-context',
    DOCKER_HOST: 'tcp://configured.example.test:2376',
    DOCKER_CONFIG: 'relative fixture',
    SSH_AUTH_SOCK: '/fixture/auth.sock',
    DOCKER_AUTH_CONFIG: 'fixture-registry-config',
    OPENROUTER_API_KEY: 'fixture-provider-value',
  });
  const inspect = fixtureInspect();
  const selection = await select(inspect, env);
  env.PATH = otherBin;
  env.DOCKER_CONTEXT = 'other-context';
  const launched = vi.fn((invocation: DockerEndpointInvocation) => invocation.executable);
  expect(await selection.use(startup(), launched)).toBe(cli);
  expect(inspect).toHaveBeenCalledTimes(2);
  const [initial, firstArgs] = inspect.mock.calls[0]!;
  const [pinned, secondArgs] = inspect.mock.calls[1]!;
  expect(initial).toMatchObject({ executable: cli, cwd: root, selectorArgs: [] });
  expect(firstArgs).toEqual([
    'context',
    'inspect',
    '--format',
    '[{{json .Name}},{{json .Endpoints.docker.Host}},{{json .Endpoints.docker.SkipTLSVerify}}]',
  ]);
  expect(secondArgs).toEqual(['--context=fixture', ...firstArgs]);
  expect(pinned.env).toEqual({
    PATH: selectorEnv().PATH,
    DOCKER_CONTEXT: 'ambient-context',
    DOCKER_HOST: 'tcp://configured.example.test:2376',
    DOCKER_CONFIG: 'relative fixture',
    SSH_AUTH_SOCK: '/fixture/auth.sock',
  });
  expect(Object.isFrozen(pinned.env)).toBe(true);
  expect(Object.isFrozen(pinned.selectorArgs)).toBe(true);
  expect(launched).toHaveBeenCalledExactlyOnceWith(pinned);
  expect(JSON.stringify(selection)).toBe('{}');
});

it.each([socket, 'npipe:////./pipe/docker_engine', 'tcp://fixture.example.test:2376'])(
  'pins the default endpoint using the CLI-reported host in the environment',
  async (host) => {
    const inspect = fixtureInspect('default', host, true);
    const selection = await select(inspect, selectorEnv({ DOCKER_TLS: '1' }));
    const launch = vi.fn();
    await selection.use(startup(), launch);
    const [initial] = inspect.mock.calls[0]!;
    const [pinned, args] = inspect.mock.calls[1]!;
    expect(initial.env.DOCKER_HOST).toBeUndefined();
    expect(pinned.env.DOCKER_HOST).toBe(host);
    expect(pinned.env.DOCKER_TLS).toBe('1');
    expect(args[0]).toBe('--context=default');
    expect(args).not.toContain(host);
    expect(launch).toHaveBeenCalledTimes(1);
  }
);

it.each([
  ['another', socket, false],
  ['fixture', 'ssh://fixture.example.test', false],
  ['fixture', socket, true],
])('refuses a changed name, host, or TLS verification setting before launch', async (...next) => {
  const inspect = fixtureInspect();
  const selection = await select(inspect);
  inspect.mockResolvedValueOnce(JSON.stringify(next));
  const launch = vi.fn();
  await expect(selection.use(startup(), launch)).rejects.toThrow(
    'The selected Docker context changed.'
  );
  expect(launch).not.toHaveBeenCalled();
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(inspect.mock.calls[1]?.[1][0]).toBe('--context=fixture');
});

it('never searches for another executable after its selected file changes', async () => {
  const inspect = fixtureInspect();
  const selection = await select(
    inspect,
    selectorEnv({ PATH: 'installed bin' + delimiter + otherBin })
  );
  await writeFile(join(otherBin, cliName), 'another fixture', { mode: 0o700 });
  await writeFile(cli, 'changed fixture');
  const launch = vi.fn();
  await expect(selection.use(startup(), launch)).rejects.toThrow(
    'The selected Docker CLI executable changed.'
  );
  expect(launch).not.toHaveBeenCalled();
  expect(inspect).toHaveBeenCalledTimes(1);
});

it('checks the executable again before handing the selection to the caller', async () => {
  const inspect = fixtureInspect();
  const selection = await select(inspect);
  inspect.mockImplementationOnce(async () => {
    await writeFile(cli, 'replaced during read-only inspection');
    return JSON.stringify(['fixture', socket, false]);
  });
  const launch = vi.fn();
  await expect(selection.use(startup(), launch)).rejects.toThrow(
    'The selected Docker CLI executable changed.'
  );
  expect(launch).not.toHaveBeenCalled();
});

it('refuses to inspect when no Docker executable exists on the admitted PATH', async () => {
  const inspect = fixtureInspect();
  await expect(select(inspect, selectorEnv({ PATH: otherBin }))).rejects.toThrow(
    'The Docker CLI executable is unavailable.'
  );
  expect(inspect).not.toHaveBeenCalled();
});

it('returns a bounded generic error for opaque output and subprocess failures', async () => {
  const inspect = fixtureInspect();
  const sample = 'fixture-value-from-local-context';
  for (const response of [sample, JSON.stringify(['fixture', 'x'.repeat(5000), false])]) {
    inspect.mockResolvedValueOnce(response);
    await expect(select(inspect)).rejects.toEqual(
      new Error('The Docker CLI could not resolve its context.')
    );
  }
  inspect.mockRejectedValueOnce(new Error(sample));
  await expect(select(inspect)).rejects.toEqual(
    new Error('The Docker CLI could not resolve its context.')
  );
  expect(inspect).toHaveBeenCalledTimes(3);
});

it('leaves the caller unstarted when the owner closes during context inspection', async () => {
  const inspect = fixtureInspect();
  const selection = await select(inspect);
  const owner = new AbortController();
  inspect.mockImplementationOnce(async (_invocation, _args, signal) => {
    expect(signal).toBe(owner.signal);
    owner.abort();
    return JSON.stringify(['fixture', socket, false]);
  });
  const launch = vi.fn();
  await expect(selection.use(owner.signal, launch)).rejects.toMatchObject({ name: 'AbortError' });
  expect(launch).not.toHaveBeenCalled();
});
