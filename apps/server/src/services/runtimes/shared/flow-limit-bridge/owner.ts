/** One native process owns one listener, one credential and its turn queues. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { stillBound, type RunReader, type ActiveWorker } from './binding.js';
import { evaluateWorker, type VerifiedEvaluator } from './evaluate.js';
import {
  parseCall,
  quiet,
  type NativeCall,
  type WarningReply,
  type WorkerContext,
} from './protocol.js';

/** The process supplies its current turn by object identity and its own trusted install owner. */
export interface WarningAuthority {
  runtime: WorkerContext['runtime'];
  runs: RunReader;
  /** Only a tool currently owned by this process can return a live binding. */
  active(call: NativeCall): ActiveWorker | undefined;
  /** Hold the exact approved snapshot until the callback and child have finished. */
  withApproval(
    worker: ActiveWorker,
    signal: AbortSignal,
    run: (approved: VerifiedEvaluator) => Promise<WarningReply>
  ): Promise<WarningReply>;
}

const endpoint = '/v1/flow/after-tool';
function digest(key: string): Buffer {
  return createHash('sha256').update(key).digest();
}

async function body(
  req: IncomingMessage,
  runtime: WarningAuthority['runtime']
): Promise<NativeCall | undefined> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 8192) return;
    chunks.push(chunk);
  }
  if (!req.complete) return;
  return parseCall(Buffer.concat(chunks), runtime);
}

/** Constructed without I/O. The owner opens it only for an eligible native process. */
export class FlowWarningOwner {
  private server?: Server;
  private keyHash?: Buffer;
  private host?: string;
  private readonly stopping = new AbortController();
  private readonly queues = new Map<ActiveWorker, Promise<void>>();
  private pending = 0;
  private readonly authority: WarningAuthority;

  constructor(authority: WarningAuthority) {
    this.authority = authority;
  }

  /** Hand the secret directly to the native owner once, never to logs, argv or the environment. */
  async open(): Promise<{ url: string; key: string }> {
    if (this.server || this.stopping.signal.aborted)
      throw new Error('Warning channel unavailable.');
    const server = createServer({ maxHeaderSize: 4096 }, (req, res) => this.receive(req, res));
    this.server = server;
    server.maxConnections = 16;
    server.maxRequestsPerSocket = 1;
    server.setTimeout(1500, (socket) => socket.destroy());
    server.on('connection', (socket) => {
      const limit = setTimeout(() => socket.destroy(), 2000);
      socket.once('close', () => clearTimeout(limit));
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening', { signal: this.stopping.signal });
      const address = server.address();
      if (!address || typeof address === 'string' || this.stopping.signal.aborted)
        throw new Error();
      this.host = '127.0.0.1:' + address.port;
      const key = randomBytes(32).toString('base64url');
      this.keyHash = digest(key);
      return { url: 'http://' + this.host + endpoint, key };
    } catch (cause) {
      server.close();
      throw new Error('Warning channel unavailable.', { cause });
    }
  }

  /** Stop admission before native cancellation. An old credential never moves to a new process. */
  stopAdmission(): void {
    this.keyHash = undefined;
    this.stopping.abort();
  }

  /** Called once the owning native process exits. Drain its children before returning. */
  async dispose(): Promise<void> {
    this.stopAdmission();
    const server = this.server;
    if (server) {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    }
    await Promise.all(this.queues.values());
  }

  private receive(req: IncomingMessage, res: ServerResponse): void {
    const disconnected = new AbortController();
    const answer = (status: number, value?: WarningReply) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        connection: 'close',
      });
      res.end(value ? JSON.stringify(value) : '{}');
    };
    const timer = setTimeout(() => {
      disconnected.abort();
      answer(200, quiet('timeout'));
    }, 1500);
    res.once('close', () => {
      clearTimeout(timer);
      disconnected.abort();
    });
    const { headers } = req;
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.method !== 'POST' ||
      req.url !== endpoint ||
      headers.host !== this.host ||
      headers.origin !== undefined ||
      headers['sec-fetch-site'] !== undefined ||
      headers['content-type'] !== 'application/json' ||
      headers['content-encoding'] !== undefined ||
      Number(headers['content-length']) > 8192
    )
      return answer(400);
    const auth = headers.authorization;
    if (
      !this.keyHash ||
      !auth ||
      !/^Bearer [a-zA-Z0-9_-]{43}$/.test(auth) ||
      req.headersDistinct.authorization?.length !== 1 ||
      req.headersDistinct.host?.length !== 1 ||
      !timingSafeEqual(digest(auth.slice(7)), this.keyHash)
    )
      return answer(401);

    void body(req, this.authority.runtime)
      .then(async (call) => {
        if (!call) return answer(400);
        if (disconnected.signal.aborted || this.stopping.signal.aborted)
          return answer(200, quiet('closed'));
        const result = await this.enqueue(call, disconnected.signal);
        answer(200, result);
      })
      .catch(() => answer(400));
  }

  private async enqueue(call: NativeCall, request: AbortSignal): Promise<WarningReply> {
    if (this.stopping.signal.aborted) return quiet('closed');
    if (this.pending >= 8) return quiet('busy');
    const binding = this.authority.active(call);
    if (!binding || binding.worker.runtime !== this.authority.runtime || !binding.owns(call))
      return quiet('unbound');
    const signal = AbortSignal.any([request, binding.signal, this.stopping.signal]);
    const live = () =>
      !signal.aborted && this.authority.active(call) === binding && binding.owns(call);
    const bound = async () =>
      live() && (await stillBound(binding, this.authority.runs, signal)) && live();
    const previous = this.queues.get(binding) ?? Promise.resolve();
    this.pending++;
    const job = previous
      .then(async () => {
        if (!(await bound())) return quiet('unbound');
        return this.authority.withApproval(binding, signal, async (approved) => {
          if (!(await bound()) || !approved.current()) return quiet('unbound');
          const result = await evaluateWorker(approved, binding, signal);
          return (await bound()) && approved.current() && live() ? result : quiet('closed');
        });
      })
      .catch(() => quiet('unknown'));
    const settled = job.then(() => {});
    this.queues.set(binding, settled);
    try {
      const reply = await job;
      return live() ? reply : quiet('closed');
    } finally {
      this.pending--;
      if (this.queues.get(binding) === settled) this.queues.delete(binding);
    }
  }
}
