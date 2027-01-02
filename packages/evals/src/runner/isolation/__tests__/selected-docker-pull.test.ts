import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { describe, expect, it, onTestFinished } from 'vitest';
import { DockerLauncher } from '../docker-launcher.js';
import { createLauncherResolver } from '../resolve-launcher.js';
import { selectDockerEndpoint } from '../selected-docker-endpoint.js';
import { ownPullServer } from '../selected-docker-pull.js';

const image = 'fixture-local:stable';
const query = 'fromImage=docker.io%2Flibrary%2Ffixture-local&tag=stable';
const digest = 'sha256:' + 'b'.repeat(64);
const containerId = 'a'.repeat(64);
// The CLI boundary has only a fixture home, synthetic opaque auth and two private sockets.
const cli = String.raw`
const fs = require('node:fs');
const http = require('node:http');
const [host, ...args] = process.argv.slice(2);
const root = process.cwd();
if (args.join(' ') === 'version --format {{.Client.Os}}/{{.Client.Arch}}') { if (host !== '--context=fixture') process.exit(1); process.stdout.write('darwin/arm64\n'); process.exit(0); }
if (process.env.HOME !== root ||
    process.env.DOCKER_CONFIG !== root || process.env.PATH !== root ||
    process.env.FIXTURE_WORKLOAD || process.env.DOCKER_HOST) process.exit(1);
const remote = JSON.parse(fs.readFileSync(root + '/fixture.json', 'utf8')).remote;
if (remote) {
  if (host !== '--host=' + remote || args.join(' ') !== 'system dial-stdio' ||
      process.env.DOCKER_API_VERSION !== '1.44') process.exit(1);
  if (remote.startsWith('ssh:')) {
    if (process.env.SSH_AUTH_SOCK !== root + '/agent' || process.env.DOCKER_CERT_PATH) process.exit(1);
  } else if (process.env.DOCKER_TLS_VERIFY !== '1' || process.env.SSH_AUTH_SOCK ||
      process.env.DOCKER_CERT_PATH !== root + '/tls/docker') process.exit(1);
} else if (!host.startsWith('--host=unix:///')) process.exit(1);
// Even a remote selector only reaches the private fixture socket.
const socketPath = remote ? root + '/e' : host.slice('--host=unix://'.length);
if (args.join(' ') === 'system dial-stdio' && socketPath === root + '/e') {
  if (process.env.PASSWORD_STORE_DIR) process.exit(1);
  const s = require('node:net').createConnection(socketPath);
  process.stdin.pipe(s).pipe(process.stdout);
} else if (args.join(' ') === 'version --format {{.Client.APIVersion}}' && socketPath === root + '/e') {
  if (process.env.DOCKER_API_VERSION) process.exit(1);
  const config = JSON.parse(fs.readFileSync(root + '/fixture.json', 'utf8'));
  http.get({socketPath, path:'/v' + config.apiVersion + '/version', headers:{'x-fixture-cli-version':'1'}}, res => {
    res.resume();
    res.on('end', () => {
      if (res.statusCode !== 200) process.exitCode = 1;
      else process.stdout.write(config.apiVersion + '\n');
    });
  }).on('error', () => { process.exitCode = 1; });
} else {
  const config = JSON.parse(fs.readFileSync(root + '/fixture.json', 'utf8'));
  if (JSON.stringify(args) !== JSON.stringify(['image','pull','--quiet','--',config.image]) ||
      process.env.DOCKER_DEFAULT_PLATFORM !== config.platform ||
      process.env.DOCKER_API_VERSION !== config.apiVersion ||
      (fs.statSync(require('node:path').dirname(socketPath)).mode & 0o077) !== 0 ||
      process.env.PASSWORD_STORE_DIR !== root + '/fixture-vault') process.exit(1);
  function request(method, path, headers) {
    return new Promise((done,fail) => {
      http.request({socketPath, method, path, headers}, res => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('error', fail);
        res.on('end', () => res.statusCode === 200 ? done({res,body}) : fail());
      }).on('error', fail).end();
    });
  }
  async function pull() {
    const ping = await request('HEAD', '/_ping');
    if (ping.res.headers['api-version'] !== '1.52') throw Error();
    const target = '/v' + (config.apiVersion || '1.52') + '/images/create?' + config.query;
    const send = () => request('POST', target, {'x-registry-auth':config.auth});
    const result = await send();
    if (JSON.parse(result.body).error) throw Error();
    if (config.mode === 'repeat') await send();
  }
  pull().catch(() => { process.exitCode = 1; });
}
`;

async function fixture(
  scenario: string | { transport: 'ssh' | 'tls'; reply: 'framed' | 'eof' | 'changed' },
  ref = image,
  requested = query,
  platform?: string,
  apiVersion?: string
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dkr-')));
  const address = join(root, 'e');
  const remote = typeof scenario === 'string' ? undefined : scenario;
  const mode = typeof scenario === 'string' ? scenario : 'cached';
  const host = remote
    ? remote.transport === 'ssh'
      ? 'ssh://fixture.invalid'
      : 'tcp://fixture.invalid:2376'
    : 'unix://' + address;
  const expectedApi = apiVersion ?? (mode === 'local' ? undefined : '1.44');
  const main = new AbortController();
  const scope = new AbortController();
  const creates: { name: string; body: string; platform: string | null }[] = [];
  const pulls: unknown[] = [];
  const checks = new WeakSet<Socket>();
  const cliVersionRequests: string[] = [];
  let daemon = 'fixture';
  let status = '';
  let closing = false;
  let cleanupIdentityChecks = 0;
  const cleanup: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://fixture');
    const prefix = expectedApi ? '/v' + expectedApi : '';
    function json(code: number, object: unknown) {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(object));
    }
    if (url.pathname === prefix + '/version') {
      if (req.headers['x-fixture-cli-version'] === '1') cliVersionRequests.push(url.pathname);
      return json(200, { Version: 'fixture', ApiVersion: '1.52' });
    }
    if (url.pathname === prefix + '/images/dorkos-eval%3Alatest/json')
      return json(200, { Id: digest });
    if (url.pathname === prefix + '/info') {
      if (closing) cleanupIdentityChecks++;
      checks.add(req.socket);
      return json(200, { ID: daemon });
    }
    if (url.pathname === '/_ping') {
      if (mode === 'changed') daemon = 'replacement';
      res.setHeader('API-Version', '1.52');
      return res.end('OK');
    }
    if (url.pathname === '/v' + (expectedApi ?? '1.52') + '/images/create') {
      pulls.push({
        query: url.searchParams.toString(),
        checked: checks.has(req.socket),
        auth: req.headers['x-registry-auth'],
      });
      if (mode === 'closed') return scope.abort();
      if (mode === 'partial') {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
        return res.end('{}', () => req.socket.destroy());
      }
      return json(200, mode === 'error' ? { error: 'fixture' } : { status: 'done' });
    }
    if (url.pathname === prefix + '/containers/create') {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk;
      });
      return req.once('end', () => {
        creates.push({
          name: url.searchParams.get('name')!,
          body,
          platform: url.searchParams.get('platform'),
        });
        if (!['cached', 'local', 'resolver'].includes(mode) && creates.length === 1)
          return json(404, { message: 'No such image: ' + ref });
        status = 'created';
        json(201, { Id: containerId });
      });
    }
    const target = prefix + '/containers/' + containerId;
    if (!url.pathname.startsWith(target)) return json(404, {});
    const action = url.pathname.slice(target.length);
    if (closing)
      cleanup.push(
        action === '/json' ? status || 'absent' : req.method === 'DELETE' ? 'delete' : action
      );
    if (
      remote?.reply === 'eof' &&
      action === '/json' &&
      (remote.transport === 'tls' ? status === 'exited' : !status)
    ) {
      res.useChunkedEncodingByDefault = false;
      res.setHeader('Connection', 'close');
    }
    if (action === '/json' && status)
      return json(200, {
        Id: containerId,
        Name: '/' + creates[0]!.name,
        Config: JSON.parse(creates[0]!.body),
        State: {
          Status: status,
          Running: status === 'running',
          Paused: false,
          Restarting: false,
          Dead: false,
        },
      });
    if (action === '/json') return json(404, { message: 'No such container: ' + containerId });
    if (action === '/start') status = 'running';
    else if (action === '/stop') status = 'exited';
    else if (req.method === 'DELETE') status = '';
    else return json(404, {});
    res.writeHead(204).end();
  });
  onTestFinished(async () => {
    main.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  server.listen(address);
  await once(server, 'listening');
  await writeFile(join(root, 'docker'), '#!' + process.execPath + '\n' + cli, { mode: 0o700 });
  if (remote?.transport === 'ssh') await writeFile(join(root, 'ssh'), 'unused', { mode: 0o700 });
  if (remote?.transport === 'tls') {
    await mkdir(join(root, 'tls', 'docker'), { recursive: true });
    await writeFile(join(root, 'tls', 'docker', 'ca.pem'), 'fixture only');
  }
  await writeFile(
    join(root, 'fixture.json'),
    JSON.stringify({
      mode,
      remote: remote && host,
      image: ref,
      query: requested,
      auth: 'opaque-fixture',
      platform,
      apiVersion: expectedApi,
    })
  );
  const endpoint = await selectDockerEndpoint({
    cwd: root,
    env: {
      HOME: root,
      PATH: root,
      DOCKER_CONFIG: root,
      PASSWORD_STORE_DIR: join(root, 'fixture-vault'),
      ...(remote ? { SSH_AUTH_SOCK: join(root, 'agent'), DOCKER_API_VERSION: '1.44' } : {}),
      ...(platform === undefined ? {} : { DOCKER_DEFAULT_PLATFORM: platform }),
      ...(apiVersion === undefined ? {} : { DOCKER_API_VERSION: apiVersion }),
    },
    signal: main.signal,
    inspect: async (_invocation, args) =>
      JSON.stringify(
        args.at(-1)?.includes('TLSPath')
          ? ['fixture', host, false, join(root, 'tls'), ['ca.pem']]
          : ['fixture', host, false]
      ),
  });
  const resolver =
    mode === 'resolver'
      ? createLauncherResolver({
          isolation: 'docker',
          runId: 'fixture-run',
          selectEndpoint: async () => endpoint,
        })
      : undefined;
  const direct = new DockerLauncher({
    image: ref,
    selection: {
      main: main.signal,
      runId: 'fixture-run',
      endpoint,
      localCli: mode !== 'local',
      ...(mode === 'preflight' ? { pin: { endpointIdentity: host, daemonIdentity: daemon } } : {}),
    },
  });
  async function launch() {
    try {
      const launcher = resolver ? await resolver.forCase({}) : direct;
      if (!launcher) throw new Error('Expected an admitted Docker launcher.');
      const launched = await launcher.launch({
        signal: scope.signal,
        dorkHome: join(root, '.dork'),
        env: { FIXTURE_WORKLOAD: 'container-only' },
        host: '127.0.0.1',
        port: 0,
      });
      closing = true;
      if (remote?.reply === 'changed') daemon = 'replacement';
      if (remote?.transport === 'ssh') scope.abort();
      await launched.kill({ failed: remote?.transport === 'tls' });
      return launched.containerId;
    } finally {
      resolver?.close();
    }
  }
  return {
    creates,
    pulls,
    launch,
    cliVersionRequests,
    cleanup,
    cleanupIdentityChecks: () => cleanupIdentityChecks,
  };
}

function delayedLane() {
  return new Duplex({
    read() {},
    write(_chunk, _encoding, done) {
      done();
    },
    destroy(error, done) {
      setImmediate(() => done(error));
    },
  });
}

it('aborts and joins inherited pull streams even without an HTTP listener', async () => {
  const owner = new AbortController();
  const server = createServer((_req, res) => res.write('{"status":"started"}\n'));
  const close = ownPullServer(server, owner.signal);
  const lanes = Array.from({ length: 3 }, delayedLane);
  const requested = once(server, 'request');
  for (const lane of lanes) server.emit('connection', lane);
  lanes[0]!.push('POST /images/create HTTP/1.1\r\nHost: docker\r\nContent-Length: 0\r\n\r\n');
  lanes[1]!.push('HEAD /_ping HTTP/1.1\r\n');
  await requested;
  owner.abort();
  const interrupted = lanes.every((lane) => lane.destroyed);
  await close();
  expect(interrupted).toBe(true);
  expect(lanes.every((lane) => lane.closed)).toBe(true);
});

it('joins an accepted stream handed over during close without an owner abort', async () => {
  const server = createServer();
  const close = ownPullServer(server, new AbortController().signal);
  const first = delayedLane();
  const late = delayedLane();
  server.emit('connection', first);
  first.once('close', () => server.emit('connection', late));
  await close();
  expect(late.destroyed).toBe(true);
  expect(late.closed).toBe(true);
});

describe.skipIf(process.platform === 'win32')('selected CLI image acquisition', () => {
  // Exercise scope loss on SSH and retention after a failed case on TLS.
  for (const transport of ['ssh', 'tls'] as const) {
    it.each(['framed', 'eof', 'changed'] as const)(
      'checks %s cleanup evidence through the ' + transport + ' selector',
      async (reply) => {
        const f = await fixture({ transport, reply });
        if (reply === 'framed') expect(await f.launch()).toBe(containerId);
        else await expect(f.launch()).rejects.toThrow('Docker eval cleanup failed');
        const expected =
          transport === 'ssh'
            ? ['running', '/stop', 'exited', 'delete', 'absent']
            : ['running', '/stop', 'exited'];
        expect(f.cleanupIdentityChecks()).toBeGreaterThan(0);
        expect(f.cleanup).toEqual(reply === 'changed' ? [] : expected);
      }
    );
  }

  it('uses the selected API version for custody and forwards the CLI pull version once', async () => {
    const f = await fixture('missing', image, query, undefined, '1.44');
    expect(await f.launch()).toBe(containerId);
    expect(f.creates).toHaveLength(2);
    expect(f.pulls).toEqual([{ checked: true, auth: 'opaque-fixture', query }]);
    expect(f.cliVersionRequests).toEqual([]);
  });

  it('negotiates once before cached image admission and reuses the version for launch', async () => {
    const f = await fixture('resolver');
    expect(await f.launch()).toBe(containerId);
    expect(f.cliVersionRequests).toEqual(['/v1.44/version']);
    expect(f.creates).toHaveLength(1);
    expect(JSON.parse(f.creates[0]!.body)).toMatchObject({ Image: digest });
    expect(f.pulls).toEqual([]);
  });

  it('gives the local guardian the API version selected by its parent', async () => {
    const f = await fixture('local', image, query, undefined, '1.44');
    expect(await f.launch()).toBe(containerId);
    expect(f.creates).toHaveLength(1);
    expect(f.pulls).toEqual([]);
  });

  it.each([
    [image, query],
    [
      'registry.invalid:5000/fixture@' + digest,
      new URLSearchParams({ fromImage: 'registry.invalid:5000/fixture', tag: digest }).toString(),
    ],
  ])(
    'pulls the selected missing image %s once on a checked socket before the same create',
    async (ref, target) => {
      const f = await fixture('missing', ref, target);
      expect(await f.launch()).toBe(containerId);
      expect(f.creates).toHaveLength(2);
      expect(f.creates[0]).toEqual(f.creates[1]);
      expect(f.pulls).toEqual([{ checked: true, auth: 'opaque-fixture', query: target }]);
    }
  );

  it.each([
    ['linux/amd64', 'linux/amd64'],
    ['linux/x86_64', 'linux/amd64'],
    ['macos/aarch64', 'darwin/arm64'],
    ['linux', 'linux/arm64'],
    ['x86-64', 'darwin/amd64'],
    ['linux/arm/7', 'linux/arm/v7'],
  ])(
    'preserves selected platform %s in both creates and canonical pull',
    async (platform, canonical) => {
      const target = query + '&' + new URLSearchParams({ platform: canonical });
      const f = await fixture('missing', image, target, platform);
      expect(await f.launch()).toBe(containerId);
      expect(f.creates).toHaveLength(2);
      expect(f.creates[0]).toEqual(f.creates[1]);
      expect(f.creates[0]?.platform).toBe(canonical);
      expect(f.pulls).toEqual([{ checked: true, auth: 'opaque-fixture', query: target }]);
    }
  );

  it.each([
    [undefined, 'linux/amd64'],
    ['linux/amd64', undefined],
    ['linux/amd64', 'linux/arm64'],
    ['linux/amd64', 'linux/amd64&platform=linux%2Famd64'],
  ])(
    'refuses omitted, injected, changed or repeated platform (%s, %s)',
    async (configured, sent) => {
      const f = await fixture(
        'missing',
        image,
        query + (sent ? '&platform=' + sent : ''),
        configured
      );
      await expect(f.launch()).rejects.toThrow();
      expect(f.creates).toHaveLength(1);
      expect(f.pulls).toEqual([]);
    }
  );

  it('refuses a malformed explicit platform before acquisition', async () => {
    const f = await fixture('missing', image, query, 'linux//amd64');
    await expect(f.launch()).rejects.toThrow('Invalid Docker platform');
    expect(f.creates).toEqual([]);
    expect(f.pulls).toEqual([]);
  });

  it('never pulls a cached image or recovers a preflight miss', async () => {
    const cached = await fixture('cached');
    expect(await cached.launch()).toBe(containerId);
    expect(cached.pulls).toEqual([]);
    expect(cached.creates[0]?.platform).toBeNull();
    const missing = await fixture('preflight');
    await expect(missing.launch()).rejects.toThrow('image-missing');
    expect(missing.pulls).toEqual([]);
  });

  it.each(['changed', 'other-image', 'extra-tag', 'error', 'partial', 'repeat', 'closed'])(
    'refuses to retry create after %s',
    async (mode) => {
      const query =
        mode === 'other-image'
          ? 'fromImage=other&tag=stable'
          : mode === 'extra-tag'
            ? 'fromImage=fixture-local&tag=stable&tag=latest'
            : undefined;
      const f = await fixture(mode, image, query);
      await expect(f.launch()).rejects.toThrow();
      expect(f.creates).toHaveLength(1);
      expect(f.pulls).toHaveLength(['changed', 'other-image', 'extra-tag'].includes(mode) ? 0 : 1);
    }
  );
});
