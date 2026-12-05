/** Native Windows witness with owned children and no Docker daemon. */
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkedBytes } from '../../../src/run-custody/windows/artifact-files.mjs';
import {
  WINDOWS_CUSTODY_TARGETS,
  windowsCustodySha256,
} from '../../../src/run-custody/windows/build-inputs.mjs';
import {
  compileWindowsCustodyConsole,
  discoverWindowsCustodyToolchain,
} from '../../../src/run-custody/windows/build.mjs';

const artifact = 'docker-pipe-peer-witness.exe';
const sources = [
  'owner-pipe.c',
  'owner-attempt.c',
  'guardian-io.c',
  'suspended-target.c',
  'owned-job.c',
  'tests/docker-pipe-peer-witness.c',
];
const inputs = [
  ...sources,
  'owner-pipe.h',
  'owner-attempt.h',
  'guardian-io.h',
  'suspended-target.h',
  'owned-job.h',
  'tests/docker-pipe-peer.h',
];

/** A stock npipe client negotiates once. Only its version response knows this nonce. */
export function dockerVersionExchange() {
  const version = 'fixture-' + randomBytes(16).toString('hex');
  let count = 0;
  let client;
  let firstSocket;
  let connection;
  return {
    request(req, res) {
      const agent = /^Docker-Client\/(\d+\.\d+\.\d+) \(windows\)$/.exec(
        req.headers['user-agent'] ?? ''
      )?.[1];
      if (
        !agent ||
        req.headers.host !== 'api.moby.localhost' ||
        req.headers.authorization !== undefined ||
        req.headers['x-registry-auth'] !== undefined ||
        req.headers['transfer-encoding'] !== undefined ||
        (req.headers['content-length'] ?? '0') !== '0'
      ) {
        count = -1;
        res.destroy();
        return;
      }
      res.sendDate = false;
      res.setHeader('API-Version', '1.52');
      if (count === 0 && req.method === 'HEAD' && req.url === '/_ping') {
        count = 1;
        client = agent;
        firstSocket = req.socket;
        res.end();
      } else if (
        count === 1 &&
        client === agent &&
        req.method === 'GET' &&
        req.url === '/v1.52/version'
      ) {
        count = 2;
        connection = firstSocket === req.socket ? 'reused' : 'reconnected';
        const line = JSON.stringify({ Version: version, ApiVersion: '1.52' }) + '\n';
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Length', line.length);
        res.end(line);
      } else {
        count = -1;
        res.destroy();
      }
    },
    confirm(stdout) {
      if (count !== 2 || stdout.replaceAll('\r\n', '\n') !== version + '\n' + connection + '\n')
        throw new Error('The installed Docker client did not complete the exact version exchange');
      return { client, connection, result: 'private-docker-version-completed' };
    },
  };
}

// The checked pipe peer is the only source of request bytes. The Node HTTP
// parser gets a new inherited duplex, with no network listener or client config.
async function observeHttp(file, args, options, version) {
  const child = spawn(file, args, {
    ...options,
    stdio: ['ignore', 'pipe', 'pipe', 'overlapped', ...(version ? ['overlapped'] : [])],
  });
  let failure = false;
  child.once('error', () => {
    failure = true;
  });
  const close = new Promise((resolve) => child.once('close', resolve));
  let count = 0;
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    if (stdout.length + chunk.length > 128) failure = true;
    stdout = (stdout + chunk).slice(0, 128);
  });
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(0, 128);
  });
  const server = createServer((req, res) => {
    if (version) return version.request(req, res);
    if (
      ++count !== 1 ||
      req.method !== 'HEAD' ||
      req.url !== '/_ping' ||
      req.headers.host !== 'docker'
    ) {
      failure = true;
      res.destroy();
      return;
    }
    res.sendDate = false;
    res.setHeader('API-Version', '1.52');
    res.end();
  });
  for (const lane of child.stdio.slice(3)) {
    lane.on('error', () => {
      failure = true;
    });
    server.emit('connection', lane);
  }
  const code = await close;
  if (version && (failure || code !== 0 || stderr)) {
    const phase =
      /Private version witness failed during (launch|ping|version|exit|close-job|join)/.exec(
        stderr
      )?.[1];
    throw new Error('Installed Docker fixture failed during ' + (phase ?? 'private HTTP'));
  }
  if (failure || code !== 0 || (!version && count !== 1))
    throw new Error('Private HTTP witness failed: ' + (stderr.trim() || 'incomplete exchange'));
  return { stdout, stderr };
}

/** Verify peer identity, independent cancellation and the private HTTP handoff. */
export async function runDockerPipePeerWitness() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Run the private pipe witness on the Windows x64 build host');
  const target = WINDOWS_CUSTODY_TARGETS.find((entry) => entry.architecture === 'x64');
  const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
  const owner = await discoverWindowsCustodyToolchain();
  const scratch = await mkdtemp(join(await realpath(tmpdir()), 'docker-peer-'));
  try {
    const sourceSha256 = {};
    await mkdir(join(scratch, 'tests'));
    for (const name of inputs) {
      const bytes = await checkedBytes(join(root, name), 16_384);
      sourceSha256[name] = windowsCustodySha256(bytes);
      await writeFile(join(scratch, name), bytes, { flag: 'wx' });
    }
    const { compiler } = await compileWindowsCustodyConsole(
      owner,
      target,
      scratch,
      sources,
      artifact
    );
    for (const name of inputs) {
      for (const dir of [scratch, root]) {
        if (
          windowsCustodySha256(await checkedBytes(join(dir, name), 16_384)) !== sourceSha256[name]
        )
          throw new Error('Private pipe witness inputs changed during the build');
      }
    }
    const file = join(scratch, artifact);
    const artifactSha256 = windowsCustodySha256(await checkedBytes(file, 8 * 1024 * 1024));
    async function observe(args, expected, version) {
      const current = await checkedBytes(file, 8 * 1024 * 1024);
      if (windowsCustodySha256(current) !== artifactSha256)
        throw new Error('The private pipe witness executable changed');
      const argv = [randomBytes(16).toString('hex'), ...args];
      const options = {
        cwd: scratch,
        env: { SystemRoot: owner.env.SYSTEMROOT },
        windowsHide: true,
        timeout: 45_000,
        maxBuffer: 4096,
      };
      const { stdout, stderr } =
        version || args[0] === '--http'
          ? await observeHttp(file, argv, options, version)
          : await promisify(execFile)(file, argv, options);
      if (version) return version.confirm(stdout);
      if (stdout.trim() !== expected || stderr)
        throw new Error('Unexpected private pipe witness result');
      return stdout.trim();
    }
    const receipt = {
      artifact,
      artifactSha256,
      sourceSha256,
      compiler,
      architecture: target.architecture,
      result: await observe([], 'exact-peer-only'),
      cancellation: await observe(['--cancel'], 'selected-cancelled-control-completed'),
      http: await observe(['--http'], 'private-http-completed'),
    };
    // The Windows 2022 runner image installs Docker CE directly in System32.
    // Local hosts keep the synthetic checks and never probe an installation.
    if (
      process.env.GITHUB_ACTIONS === 'true' &&
      process.env.RUNNER_ENVIRONMENT === 'github-hosted'
    ) {
      const installed = join(owner.env.SYSTEMROOT, 'System32', 'docker.exe');
      const docker = await realpath(installed);
      if (docker.toLowerCase() !== installed.toLowerCase())
        throw new Error('Unexpected installed Docker client location');
      const digest = async () =>
        windowsCustodySha256(await checkedBytes(docker, 128 * 1024 * 1024));
      const sha256 = await digest();
      const exchange = await observe(['--version', docker], undefined, dockerVersionExchange());
      if ((await digest()) !== sha256) throw new Error('Installed Docker client changed');
      receipt.docker = { sha256, ...exchange };
    }
    return receipt;
  } finally {
    await rm(scratch, { recursive: true });
  }
}

if (import.meta.main) {
  if (process.argv.length !== 2) throw new Error('The private pipe witness takes no arguments');
  process.stdout.write(JSON.stringify(await runDockerPipePeerWitness()) + '\n');
}
