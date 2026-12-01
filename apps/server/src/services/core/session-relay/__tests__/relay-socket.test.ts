/**
 * @vitest-environment node
 *
 * The real WebSocket the computer dials its home with (step W4), against real
 * local servers: an upgrade answered with a plain status is read from the
 * status alone and ends as a failed dial; a redirect is never followed; and a
 * certificate for another name means the secret never leaves.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { connectRelaySocket } from '../dialer/relay-socket.js';

const SECRET = { Authorization: 'Bearer made-up-relay-secret' };
const servers: (http.Server | https.Server)[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((done) => server.close(() => done(null))))
  );
});

/** Listen on a free loopback port. */
async function listen<S extends http.Server | https.Server>(server: S): Promise<number> {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

/** Every event one dial reported, until it closed. */
async function dial(url: string): Promise<{ refused: number[]; errored: boolean }> {
  const socket = connectRelaySocket(url, SECRET);
  const seen = { refused: [] as number[], errored: false };
  socket.on('refused', (status) => seen.refused.push(status));
  socket.on('error', () => {
    seen.errored = true;
  });
  await new Promise<void>((done) => socket.on('close', done));
  return seen;
}

/** An upgrade answered with a plain HTTP response. */
function answerUpgrade(status: string, headers: string, body: string): http.Server {
  const server = http.createServer();
  server.on('upgrade', (_request, socket) => {
    socket.end(
      `HTTP/1.1 ${status}\r\n${headers}Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
    );
  });
  return server;
}

/** A self-signed certificate for `name`, in a throwaway folder. */
function certificateFor(name: string): { cert: string; key: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-relay-tls-'));
  try {
    const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        `/CN=${name}`,
        '-addext',
        `subjectAltName=DNS:${name}`,
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' }
    );
    return { cert: fs.readFileSync(cert, 'utf8'), key: fs.readFileSync(key, 'utf8') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('connectRelaySocket', () => {
  it('reads a refusal from the status alone, and ends the dial', async () => {
    // The body claims success; only the status counts.
    const port = await listen(answerUpgrade('401 Unauthorized', '', '{"status":101}'));
    const seen = await dial(`ws://127.0.0.1:${port}/api/relay/computer`);
    expect(seen.refused).toEqual([401]);
    expect(seen.errored).toBe(true);
  });

  it('never follows a redirect: the place it points to gets no request', async () => {
    let reached = 0;
    const elsewhere = http.createServer(() => (reached += 1));
    elsewhere.on('upgrade', (_request, socket) => {
      reached += 1;
      socket.destroy();
    });
    const target = await listen(elsewhere);
    const location = `Location: http://127.0.0.1:${target}/api/relay/computer\r\n`;
    const port = await listen(answerUpgrade('302 Found', location, ''));
    const seen = await dial(`ws://127.0.0.1:${port}/api/relay/computer`);
    expect(seen.refused).toEqual([302]);
    expect(reached).toBe(0);
  });

  it('sends the secret to a certificate for its own name, never to one for another name', async () => {
    const own = certificateFor('localhost');
    const other = certificateFor('other.example.test');
    const defaults = tls.getCACertificates('default');
    // Both certificates are trusted, so only the name can stop the dial.
    tls.setDefaultCACertificates([...defaults, own.cert, other.cert]);
    try {
      for (const [certificate, expected] of [
        [own, [SECRET.Authorization]],
        [other, []],
      ] as const) {
        const bearers: (string | undefined)[] = [];
        const server = https.createServer(certificate);
        server.on('upgrade', (request, socket) => {
          bearers.push(request.headers.authorization);
          socket.destroy();
        });
        const port = await listen(server);
        await dial(`wss://localhost:${port}/api/relay/computer`);
        expect(bearers).toEqual(expected);
      }
    } finally {
      tls.setDefaultCACertificates(defaults);
    }
  });
});
