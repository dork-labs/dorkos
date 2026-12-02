/**
 * The loopback listener answers only a Host that names a loopback name with its
 * own bound port (spec `computer-side-starts-alone` §5.1, C10-5b; Security's
 * Host row): a page that reaches another loopback port cannot pass.
 */
import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { startConnectorRuntimeMcpListener, type ConnectorRuntimeMcpListener } from '../listener.js';

const listeners: ConnectorRuntimeMcpListener[] = [];

afterEach(async () => {
  for (const listener of listeners.splice(0)) await listener.close();
});

/** POST to the agent route with a chosen Host header; the status it answers. */
function statusWithHost(url: string, host: string): Promise<number> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        path: target.pathname,
        method: 'POST',
        headers: { host, 'content-type': 'application/json' },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }
    );
    req.on('error', reject);
    req.end('{}');
  });
}

describe('the Host must name the listener’s own port', () => {
  it.each([
    ['the right name with another port', (port: number) => `127.0.0.1:${port + 1}`],
    ['the right name with no port', () => 'localhost'],
  ])('refuses %s', async (_case, hostFor) => {
    const listener = await startConnectorRuntimeMcpListener({
      principals: {} as never,
      serverFactory: () => null,
      agentServerFactory: () => null,
    });
    listeners.push(listener);
    const port = Number(new URL(listener.agentUrl).port);
    expect(await statusWithHost(listener.agentUrl, hostFor(port))).toBe(403);
  });

  it('lets the exact name and port through to the route', async () => {
    const listener = await startConnectorRuntimeMcpListener({
      principals: {} as never,
      serverFactory: () => null,
      agentServerFactory: () => null,
    });
    listeners.push(listener);
    const port = Number(new URL(listener.agentUrl).port);
    expect(await statusWithHost(listener.agentUrl, `localhost:${port}`)).not.toBe(403);
  });
});
