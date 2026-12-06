import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { expect, it, onTestFinished } from 'vitest';
import type { SelectedDockerEndpoint } from '../selected-docker-endpoint.js';
import { selectedDockerNetnsChannel } from '../selected-docker-engine-read.js';
import { localDockerEngineDial } from '../selected-docker-engine-wire.js';
import { probeSelectedDockerImage } from '../selected-docker-image.js';

it('refuses an invalid explicit API version before opening an Engine connection', async () => {
  const open = localDockerEngineDial({
    apiVersion: 'fixture-invalid',
    async useLocalAddress() {
      throw new Error('Unexpected Engine connection');
    },
  });
  await expect(open(new AbortController().signal)).rejects.toThrow('Invalid Docker API version.');
});

it.skipIf(process.platform === 'win32')(
  'keeps the API version across image admission and an attached exec',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dapi-'));
    const socket = join(directory, 'engine.sock');
    const host = 'unix://' + socket;
    const id = 'a'.repeat(64);
    const imageId = 'sha256:' + 'b'.repeat(64);
    const execId = 'c'.repeat(64);
    const name = 'dorkos-eval-e8c1eb82-18aa-48d5-9af9-06e14dbd3b37';
    const labels = {
      'dorkos-eval': '1',
      'dorkos-eval-run': 'fixture',
      'dorkos-eval-scope': 'scope',
    };
    const daemonIdentity = 'fixture-daemon';
    const prefix = '/v1.44';
    const paths: string[] = [];
    const server = createServer((request, response) => {
      const path = request.url!;
      paths.push(path);
      const replies: Record<string, unknown> = {
        [prefix + '/version']: { Version: 'fixture' },
        [prefix + '/info']: { ID: daemonIdentity },
        [prefix + '/images/fixture%3Alocal/json']: { Id: imageId },
        [prefix + '/containers/' + id + '/json']: {
          Id: id,
          Name: '/' + name,
          State: {
            Status: 'running',
            Running: true,
            Paused: false,
            Restarting: false,
            Dead: false,
          },
          Config: { Labels: labels },
        },
        [prefix + '/containers/' + id + '/exec']: { Id: execId },
      };
      const reply = replies[path];
      response.statusCode = !reply ? 404 : request.method === 'POST' ? 201 : 200;
      response.end(JSON.stringify(reply ?? {}));
    });
    const output = Buffer.from('fixture output');
    server.on('upgrade', (request, peer) => {
      paths.push(request.url!);
      if (request.url !== prefix + '/exec/' + execId + '/start') return peer.destroy();
      const header = Buffer.alloc(8);
      header[0] = 1;
      header.writeUInt32BE(output.length, 4);
      peer.end(
        Buffer.concat([
          Buffer.from(
            'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Type: application/vnd.docker.multiplexed-stream\r\n\r\n'
          ),
          header,
          output,
        ])
      );
    });
    onTestFinished(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    });
    server.listen(socket);
    await once(server, 'listening');
    const endpoint: SelectedDockerEndpoint = {
      apiVersion: 'v1.44',
      async use() {
        throw new Error('Unexpected CLI call');
      },
      async useLocalAddress(signal, read) {
        signal.throwIfAborted();
        return read({ host, path: socket });
      },
    };
    const signal = AbortSignal.timeout(2_000);
    const pin = { daemonIdentity, endpointIdentity: host };
    expect(await probeSelectedDockerImage(endpoint, 'fixture:local', signal)).toEqual({
      kind: 'available',
      selected: { imageId, pin },
    });
    const open = selectedDockerNetnsChannel(localDockerEngineDial(endpoint), pin, {
      id,
      name,
      labels,
    });
    const channel = await open(id, 3000, signal);
    try {
      expect(await text(channel.stdout)).toBe(output.toString());
    } finally {
      channel.close();
    }
    expect(paths).toEqual(
      [
        '/version',
        '/info',
        '/info',
        '/images/fixture%3Alocal/json',
        '/info',
        '/containers/' + id + '/json',
        '/containers/' + id + '/exec',
        '/exec/' + execId + '/start',
      ].map((path) => prefix + path)
    );
  }
);
