import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { SelectedDockerEndpoint } from '../selected-docker-endpoint.js';
import { probeSelectedDockerImage } from '../selected-docker-image.js';

const image = 'fixture-local:stable';
const imageId = 'sha256:' + 'a'.repeat(64);

async function engine(changeDaemon: boolean) {
  const directory = await mkdtemp('/tmp/dorkos-image-');
  const socket = join(directory, 'engine.sock');
  const requested: string[] = [];
  let information = 0;
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://fixture');
    requested.push(path.pathname);
    switch (path.pathname) {
      case '/version':
        return response.end(JSON.stringify({ Version: 'fixture' }));
      case '/info':
        information++;
        return response.end(
          JSON.stringify({ ID: changeDaemon && information > 1 ? 'other' : 'selected' })
        );
      case '/images/json':
        expect(path.searchParams.get('filters')).toBe(JSON.stringify({ reference: [image] }));
        return response.end(JSON.stringify([{ Id: imageId }]));
      default:
        response.statusCode = 404;
        return response.end(JSON.stringify({ message: 'fixture image inspect miss' }));
    }
  });
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true });
  });
  server.listen(socket);
  await once(server, 'listening');
  const endpoint: SelectedDockerEndpoint = {
    async use() {
      throw new Error('Unexpected ambient CLI');
    },
    async useLocalAddress(signal, read) {
      signal.throwIfAborted();
      return read({ host: 'unix://' + socket, path: socket });
    },
  };
  return { endpoint, requested, socket };
}

it('keeps the exact local image from the list fallback on the same daemon', async () => {
  const { endpoint, requested, socket } = await engine(false);
  expect(await probeSelectedDockerImage(endpoint, image, AbortSignal.timeout(2_000))).toEqual({
    kind: 'available',
    selected: {
      imageId,
      pin: { endpointIdentity: 'unix://' + socket, daemonIdentity: 'selected' },
    },
  });
  expect(requested).toEqual([
    '/version',
    '/info',
    '/info',
    '/images/fixture-local%3Astable/json',
    '/info',
    '/images/json',
  ]);
});

it('leaves the image unconfirmed if the daemon changes before verification', async () => {
  const { endpoint, requested } = await engine(true);
  expect(await probeSelectedDockerImage(endpoint, image, AbortSignal.timeout(2_000))).toEqual({
    kind: 'unavailable',
    reason: 'unconfirmed',
  });
  expect(requested).toEqual(['/version', '/info', '/info', '/info']);
});
