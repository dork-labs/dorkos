/**
 * One pipe's listener on a Mac home (spec `space-computer-contract` §4.6, step
 * W6; Security's M1): a server of its own, bound to `127.0.0.1`, that serves
 * exactly two things and nothing else.
 *
 * - `POST /relay/link`: a far computer redeeming a link code minted for this
 *   pipe.
 * - A WebSocket upgrade at `/relay/computer`: a computer linked through this
 *   pipe dialling its home.
 *
 * **Why a server of its own.** Whatever comes through an SSH forward or from
 * the VM reaches this Mac from a loopback address, and the main listener reads
 * a loopback request as a person at this computer. So a pipe never reaches the
 * main listener, the front door, the `/api` chain or the shared upgrade
 * router: this server has no route but the two, and every other method, path
 * (a trailing slash, another case), upgrade or `Host` is refused before
 * anything is read. Each request is this pipe's by construction: the handlers
 * are handed the pipe from this listener's own closure, never anything the
 * request names ({@link pipeOf} reads the same mark for a test). The far
 * computer's `Host` must be exactly the pipe's far origin's host, as it dials it.
 *
 * @module services/core/mac-home/pipe-listener
 */
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { RELAY_MAC_DIAL_PATH, RELAY_MAC_LINK_PATH } from '@dorkos/shared/wire/link';
import type { MacHomePipe } from './pipe-store.js';

/** What a pipe's listener hands each request it accepts: the request and its pipe. */
export interface PipeHandlers {
  /** A link request through this pipe: `POST /relay/link` with this pipe's `Host`. */
  link(req: IncomingMessage, res: ServerResponse, pipe: MacHomePipe): void;
  /** A dial through this pipe: an upgrade at `/relay/computer` with this pipe's `Host`. */
  dial(req: IncomingMessage, socket: Duplex, head: Buffer, pipe: MacHomePipe): void;
}

/** Which pipe each request came through, set by its listener alone. */
const pipeOfRequest = new WeakMap<IncomingMessage, string>();

/**
 * The pipe a request came through, or `null` when it did not come through a
 * pipe's listener: the mark is the listener's, never the request's.
 *
 * @param req - Any request.
 * @internal Exported for testing.
 */
export function pipeOf(req: IncomingMessage): string | null {
  return pipeOfRequest.get(req) ?? null;
}

/** The `Host` a far computer sends when it dials this pipe's far origin. */
function farHost(pipe: MacHomePipe): string {
  return new URL(pipe.farOrigin).host;
}

/** A plain refusal, saying nothing more than its status. */
function refuse(res: ServerResponse, status: 403 | 404 | 405): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
  res.end(status === 404 ? 'Not Found' : status === 403 ? 'Forbidden' : 'Method Not Allowed');
}

/** Refuse an upgrade on the raw socket. */
function refuseUpgrade(socket: Duplex, status: 403 | 404): void {
  const message = status === 404 ? 'Not Found' : 'Forbidden';
  if (socket.writable) socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

/** A listening pipe. */
export interface PipeListener {
  /** The pipe it serves. */
  readonly pipe: MacHomePipe;
  /** The loopback port it listens on. */
  readonly port: number;
  /** The address it listens on: always `127.0.0.1`. */
  readonly address: string;
  /** Stop listening and end every connection it carries. */
  close(): Promise<void>;
}

/**
 * Open one pipe's listener on `127.0.0.1`.
 *
 * @param pipe - The pipe; its `port` is used, or `0` for any free one.
 * @param handlers - What a request through it is handed to.
 */
export function openPipeListener(pipe: MacHomePipe, handlers: PipeHandlers): Promise<PipeListener> {
  const host = farHost(pipe);
  const server: Server = http.createServer((req, res) => {
    pipeOfRequest.set(req, pipe.pipeId);
    if (req.headers.host !== host) return refuse(res, 403);
    if (req.url !== RELAY_MAC_LINK_PATH) return refuse(res, 404);
    if (req.method !== 'POST') return refuse(res, 405);
    handlers.link(req, res, pipe);
  });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    pipeOfRequest.set(req, pipe.pipeId);
    if (req.headers.host !== host) return refuseUpgrade(socket, 403);
    if (req.url !== RELAY_MAC_DIAL_PATH || req.method !== 'GET') {
      return refuseUpgrade(socket, 404);
    }
    handlers.dial(req, socket, head, pipe);
  });
  // A connect that sends nothing must not hold a socket open for ever.
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;

  const sockets = new Set<Duplex>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (_req, socket: Duplex) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe.port, '127.0.0.1', () => {
      server.off('error', reject);
      const { port, address } = server.address() as AddressInfo;
      resolve({
        pipe,
        port,
        address,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}
