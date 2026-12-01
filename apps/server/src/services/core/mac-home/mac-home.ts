/**
 * A Mac as the home other computers attach to, with no hosted service between
 * them (spec `space-computer-contract` §4.6 and §4.7, step W6, DOR-5170).
 *
 * The hub's pieces do the work, handed in by startup (this domain imports no
 * other): the link answer, the relay endpoint's checks, the registry, the
 * connection class and the computer store. What is a Mac home's own:
 *
 * - **Pipes** ({@link MacHomePipe}): each SSH forward or VM reaches this Mac on
 *   a loopback listener of its own that serves `/relay/link` and
 *   `/relay/computer` and nothing else (`pipe-listener.ts`). Nothing under
 *   `/api` is served there, and neither path is served anywhere else.
 * - **Codes bound to a pipe**: only this Mac's owner mints one
 *   ({@link MacHome.mintCode}), for one pipe and the far computer's own key,
 *   both handed over out of band on the exec channel the code travels on. A
 *   pipe's link route answers 404 while no code for it is outstanding.
 * - **The key**: made when the owner mints the first agent-computer code,
 *   exactly as a hub's, and reused after. If it is gone while computers are
 *   linked, it is never quietly made again: both routes answer 503, each
 *   computer's record says the key was lost, and minting is refused until
 *   those computers are removed and linked again.
 * - **Its own off switches**: `remoteComputers.enabled` while the experiment
 *   lasts (turning it off ends every live pipe connection at once), and
 *   unlinking or pausing a computer. Remote Access is not one of them: these
 *   pipes are not reach from outside (the remote access pipe is step W24's).
 *
 * @module services/core/mac-home/mac-home
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocket, WebSocketServer } from 'ws';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { Problem } from '@dorkos/shared/problem';
import { RelayPinnedHubKeySchema } from '@dorkos/shared/session-relay';
import { RELAY_LINK_MAX_BODY_BYTES } from '@dorkos/shared/session-relay-link';
import { RELAY_MAC_DIAL_PATH } from '@dorkos/shared/wire/link';
import { problemBody } from '@dorkos/http-kit';
import type { LinkCodeTarget } from '@dorkos/shared/space-computers';
import type {
  CheckedLinkedComputers,
  LinkAnswer,
  LinkAnswerDeps,
  HubRelayEndpointDeps,
  HubRelaySigner,
  LinkCodePipe,
  LinkCodeRedemption,
  LinkedComputer,
  MintedLinkCode,
} from '../hub-relay/index.js';
import type { UpgradeDecision } from '../streams/upgrade-router.js';
import { logger } from '../../../lib/logger.js';
import { openPipeListener, type PipeListener } from './pipe-listener.js';
import {
  MacHomePipeSchema,
  bindPipeComputer,
  readPipes,
  setPipePort,
  savePipe,
  type MacHomePipe,
} from './pipe-store.js';

/** Where this Mac's home key stands. */
export type MacHomeKeyState =
  /** None yet: the owner has minted no agent-computer code. */
  | 'none'
  /** Loaded: links are answered and dials signed. */
  | 'ready'
  /** Gone while computers are linked: nothing is served, nothing new is made. */
  | 'lost'
  /** There, and could not be read: nothing is served until it can be. */
  | 'unreadable';

/** The home key's file, as startup hands it over (`hub/hub-signing-key.ts`). */
export interface MacHomeKey {
  /** Load it when the file is there. Throws when it is there and cannot be read. */
  load(): boolean;
  /** The public key, made when there is none and `mayCreate`. */
  ensure(mayCreate: boolean): string | null;
  /** Sign a relay transcript. */
  sign(data: Uint8Array): Buffer | Uint8Array;
  /** The public half, raw 32 bytes base64url. */
  publicKey(): string;
}

/** This Mac's link codes: a book of its own, never the hub's. */
export interface MacHomeCodes {
  mint(
    target: LinkCodeTarget,
    mintedBy: AuditActor | undefined,
    pipe: LinkCodePipe
  ): MintedLinkCode;
  consume(code: string, pipeId: string): LinkCodeRedemption;
  outstandingFor(pipeId: string): boolean;
}

/** What a Mac home reads and calls, handed in by startup (`startup/mac-home/`). */
export interface MacHomeDeps {
  /** The data folder. */
  dorkHome: string;
  /** Whether `remoteComputers.enabled` is on, read on every request. */
  experimentOn(): boolean;
  /** Whether a signed-in account is this computer's owner (the computer-owner check). */
  ownsThisComputer(userId: string): boolean;
  /** The linked computers, telling a file that does not parse from none. */
  rows(): CheckedLinkedComputers;
  /** The linked computer a relay secret belongs to. */
  findComputer(secret: string): LinkedComputer | null;
  /** The home key. */
  key: MacHomeKey;
  /** The link codes. */
  codes: MacHomeCodes;
  /** The hub's link answer, run with this Mac's deps. */
  answerLink(
    input: { body: unknown; fromBrowser: boolean },
    deps: LinkAnswerDeps
  ): Promise<LinkAnswer>;
  /** Store a linked computer and its record. */
  link: LinkAnswerDeps['link'];
  /** The hub's dial checks, run with this Mac's deps. */
  authorizeDial(headers: IncomingMessage['headers'], deps: HubRelayEndpointDeps): UpgradeDecision;
  /** A WebSocket server with the relay's limits. */
  socketServer(): WebSocketServer;
  /** Take a proved computer's socket into the registry. */
  accept: HubRelayEndpointDeps['accept'];
  /** The error a link through a pipe another linked computer holds throws: answered 409. */
  pipeTaken(): Error;
  /** Write the "home key lost" event on these computers' records. */
  noteKeyLost(computerIds: readonly string[]): void;
}

/** Who mints a code: the account a session or the CLI proved, and how the audit names them. */
export interface MacHomeMinter {
  /** The account the caller proved; must be this computer's owner. */
  userId: string;
  /** The audit actor the link is recorded as. */
  actor: AuditActor;
}

/** What minting came to. */
export type MacHomeMint =
  | {
      ok: true;
      /** The code, to hand the far computer on standard input. */
      code: string;
      /** When it stops working (epoch ms). */
      expiresAt: number;
      /** The origin the far computer links to and dials. */
      farOrigin: string;
      /** This Mac's public key, to hand the far computer with the code. */
      homeKey: string;
    }
  | {
      ok: false;
      reason:
        | 'not-owner'
        | 'switched-off'
        | 'no-pipe'
        | 'bad-key'
        | 'key-lost'
        | 'key-unreadable'
        | 'unreadable';
    };

/** The agent-computer kinds a Mac links: an added machine and its own VM. */
type MacHomeTarget = Extract<LinkCodeTarget, { kind: 'added' } | { kind: 'local-sealed' }>;

/** One Mac home: its pipes, their listeners, its codes and its key. */
export class MacHome {
  private keyState: MacHomeKeyState = 'none';
  private readonly listeners = new Map<string, PipeListener>();
  private readonly sockets = new Set<WebSocket>();
  private socketServerCache: WebSocketServer | null = null;

  /**
   * Hold the deps.
   *
   * @param deps - See {@link MacHomeDeps}.
   */
  constructor(private readonly deps: MacHomeDeps) {}

  /** Where the home key stands. */
  get key(): MacHomeKeyState {
    return this.keyState;
  }

  /** The home key's public half while it is ready, as minting hands it out; else `null`. */
  homeKey(): string | null {
    return this.keyState === 'ready' ? this.deps.key.publicKey() : null;
  }

  /**
   * At boot: load the key, or find it lost (and say so on each linked
   * computer's record), then open every stored pipe.
   */
  async start(): Promise<void> {
    this.keyState = this.readKeyState();
    for (const pipe of readPipes(this.deps.dorkHome)) {
      await this.listen(pipe).catch((error: unknown) => {
        logger.warn('[MacHome] A pipe could not be opened', { error: (error as Error).name });
      });
    }
  }

  /** The key's state from the disk and the linked computers. */
  private readKeyState(): MacHomeKeyState {
    try {
      if (this.deps.key.load()) return 'ready';
    } catch {
      logger.warn('[MacHome] The home key could not be read; nothing is served');
      return 'unreadable';
    }
    const linked = this.agentComputerIds();
    if (linked === null || linked.length === 0) return 'none';
    logger.warn('[MacHome] The home key is gone; every linked computer must be linked again');
    this.deps.noteKeyLost(linked);
    return 'lost';
  }

  /** The agent computers linked here, or `null` when the file does not parse. */
  private agentComputerIds(): string[] | null {
    const rows = this.deps.rows();
    if (!rows.ok) return null;
    return rows.rows.filter((row) => row.role === 'agent-computer').map((row) => row.computerId);
  }

  /**
   * Keep a pipe and open its listener. A pipe kept already with the same kind
   * and far origin keeps the computer linked through it, and its port: `port`
   * 0 picks a free loopback port the first time only, and that port is kept,
   * so a forward set up against it still reaches it after a restart.
   *
   * @param pipe - The pipe; `port` 0 keeps the kept port, or picks one the first time.
   * @returns Its listener.
   */
  async openPipe(pipe: Omit<MacHomePipe, 'v' | 'computerId'>): Promise<PipeListener> {
    const checked = MacHomePipeSchema.parse({ v: 1, ...pipe });
    const kept = readPipes(this.deps.dorkHome).find((p) => p.pipeId === checked.pipeId);
    const same =
      kept &&
      kept.via === checked.via &&
      kept.farOrigin === checked.farOrigin &&
      (checked.port === 0 || kept.port === checked.port);
    const stored = same ? kept : await savePipe(pipe, this.deps.dorkHome);
    await this.listeners.get(stored.pipeId)?.close();
    return this.listen(stored);
  }

  /**
   * Whether a code minted for this pipe is still outstanding.
   *
   * @param pipeId - The pipe.
   */
  hasOutstandingCode(pipeId: string): boolean {
    return this.deps.codes.outstandingFor(pipeId);
  }

  /** The listener of a pipe, when it is open. */
  listener(pipeId: string): PipeListener | null {
    return this.listeners.get(pipeId) ?? null;
  }

  private async listen(pipe: MacHomePipe): Promise<PipeListener> {
    const listener = await openPipeListener(pipe, {
      link: (req, res, through) =>
        void this.link(req, res, through).catch((error: unknown) => {
          logger.warn('[MacHome] A link through a pipe failed', { error: (error as Error).name });
          if (!res.headersSent) sendJson(res, 500, { error: 'Internal Server Error' });
        }),
      dial: (req, socket, head, through) => this.dial(req, socket, head, through),
    });
    this.listeners.set(pipe.pipeId, listener);
    // The first open of a pipe on any free port keeps that port from now on.
    if (pipe.port === 0) await setPipePort(pipe.pipeId, listener.port, this.deps.dorkHome);
    return listener;
  }

  /**
   * Mint a link code for one pipe, for this computer's owner only. Makes the
   * home key first, the first time, when no linked computer pinned one that is
   * gone.
   *
   * @param request - What the code makes the computer, the pipe, and the far
   *   computer's own public key, read from it out of band.
   * @param by - Who asks: the account their session or the CLI proved.
   */
  mintCode(
    request: { target: MacHomeTarget; pipeId: string; farKey: string },
    by: MacHomeMinter
  ): MacHomeMint {
    if (!this.deps.ownsThisComputer(by.userId)) return { ok: false, reason: 'not-owner' };
    if (!this.deps.experimentOn()) return { ok: false, reason: 'switched-off' };
    const pipe = readPipes(this.deps.dorkHome).find((p) => p.pipeId === request.pipeId);
    if (!pipe) return { ok: false, reason: 'no-pipe' };
    if (!RelayPinnedHubKeySchema.safeParse(request.farKey).success) {
      return { ok: false, reason: 'bad-key' };
    }
    const ready = this.readyKey();
    if (ready !== 'ready') return { ok: false, reason: ready };
    const minted = this.deps.codes.mint(request.target, by.actor, {
      pipeId: pipe.pipeId,
      farKey: request.farKey,
    });
    return {
      ok: true,
      code: minted.code,
      expiresAt: minted.expiresAt,
      farOrigin: pipe.farOrigin,
      homeKey: this.deps.key.publicKey(),
    };
  }

  /** Make the key if this is the first code and nothing pinned one; or why not. */
  private readyKey(): 'ready' | 'key-lost' | 'key-unreadable' | 'unreadable' {
    if (this.keyState === 'ready') return 'ready';
    if (this.keyState === 'lost') {
      // Only once every computer that pinned the lost key is removed: the deliberate re-pin.
      const pinned = this.agentComputerIds();
      if (pinned === null || pinned.length > 0) return 'key-lost';
      this.keyState = 'none';
    }
    if (this.keyState === 'unreadable') return 'key-unreadable';
    const linked = this.agentComputerIds();
    if (linked === null) return 'unreadable';
    if (linked.length > 0) {
      // Linked computers, and no key: never a new one in its place.
      this.keyState = 'lost';
      this.deps.noteKeyLost(linked);
      return 'key-lost';
    }
    try {
      if (this.deps.key.ensure(true) === null) return 'key-unreadable';
    } catch {
      return 'key-unreadable';
    }
    this.keyState = 'ready';
    return 'ready';
  }

  /** The key's signer while it is ready; `null` otherwise, which every route answers 503. */
  private signer(): HubRelaySigner['sign'] | null {
    return this.keyState === 'ready' ? (data) => this.deps.key.sign(data) : null;
  }

  /** A link request through a pipe. */
  private async link(req: IncomingMessage, res: ServerResponse, pipe: MacHomePipe): Promise<void> {
    // Not a home here now, or no code for this pipe: as a person's computer, 404.
    if (!this.deps.experimentOn() || !this.deps.codes.outstandingFor(pipe.pipeId)) {
      req.resume();
      return sendJson(res, 404, { error: 'Not Found' });
    }
    const body = await readCapped(req);
    if (body === 'too-large') {
      return sendProblem(
        res,
        problemBody('request_too_large', { detail: 'That link request is too large.' })
      );
    }
    const answer = await this.deps.answerLink(
      {
        body,
        fromBrowser:
          req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined,
      },
      {
        isHub: () => this.deps.experimentOn(),
        servingOrigin: () => pipe.farOrigin,
        signer: () => {
          const sign = this.signer();
          return sign ? { sign, publicKey: this.deps.key.publicKey() } : null;
        },
        owner: () => null,
        consume: (code) => this.deps.codes.consume(code, pipe.pipeId),
        link: async (input, redeemed) => {
          // A pipe serves one computer: another linked computer keeps it.
          const bound = readPipes(this.deps.dorkHome).find((p) => p.pipeId === pipe.pipeId);
          const rows = this.deps.rows();
          if (
            bound?.computerId &&
            bound.computerId !== input.computerId &&
            (!rows.ok || rows.rows.some((row) => row.computerId === bound.computerId))
          ) {
            throw this.deps.pipeTaken();
          }
          await this.deps.link(input, redeemed);
          await bindPipeComputer(pipe.pipeId, input.computerId, this.deps.dorkHome);
        },
        readable: () => this.deps.rows().ok,
        pipe: () => ({ linkedVia: pipe.via, dialPath: RELAY_MAC_DIAL_PATH }),
      }
    );
    if (answer.kind === 'not-found') return sendJson(res, 404, { error: 'Not Found' });
    if (answer.kind === 'problem') return sendProblem(res, answer.problem);
    res.setHeader('cache-control', 'no-store');
    sendJson(res, 200, answer.body);
  }

  /** A dial through a pipe: the hub's checks, with this Mac's facts. */
  private dial(req: IncomingMessage, socket: Duplex, head: Buffer, pipe: MacHomePipe): void {
    const decision = this.deps.authorizeDial(req.headers, {
      isHub: () => this.deps.experimentOn(),
      servingOrigin: () => pipe.farOrigin,
      // Only the computer linked through this pipe, read fresh.
      findComputer: (secret) => {
        const computer = this.deps.findComputer(secret);
        if (!computer || computer.role !== 'agent-computer') return null;
        const current = readPipes(this.deps.dorkHome).find((p) => p.pipeId === pipe.pipeId);
        return current?.computerId === computer.computerId ? computer : null;
      },
      sign: () => this.signer(),
      accept: (ws, computer, signer) => {
        const live = ws as unknown as WebSocket;
        this.sockets.add(live);
        live.on('close', () => this.sockets.delete(live));
        this.deps.accept(ws, computer, signer);
      },
    });
    if (!decision.ok) {
      if (socket.writable) {
        socket.write(
          `HTTP/1.1 ${decision.status} ${decision.message}\r\nConnection: close\r\n\r\n`
        );
      }
      socket.destroy();
      return;
    }
    this.socketServer().handleUpgrade(req, socket, head, (ws) => decision.open(ws));
  }

  private socketServer(): WebSocketServer {
    this.socketServerCache ??= this.deps.socketServer();
    return this.socketServerCache;
  }

  /**
   * End every live connection through a pipe: the experiment was turned off.
   * New dials meet 404 while it stays off.
   */
  closeConnections(): void {
    for (const socket of this.sockets) socket.close(1008, 'switched off');
    this.sockets.clear();
  }

  /** Close every pipe's listener and connection: at shutdown. */
  async close(): Promise<void> {
    this.closeConnections();
    const open = [...this.listeners.values()];
    this.listeners.clear();
    await Promise.all(open.map((listener) => listener.close()));
  }
}

/**
 * Read a link request's body up to the cap: its JSON, `null` when it is not
 * JSON (which the link answer refuses as not a link request), or too large.
 */
function readCapped(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > RELAY_LINK_MAX_BODY_BYTES) {
        done = true;
        resolve('too-large');
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => {
      if (!done) resolve(null);
      done = true;
    });
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendProblem(res: ServerResponse, problem: Problem): void {
  res.writeHead(problem.status, { 'content-type': 'application/problem+json; charset=utf-8' });
  res.end(JSON.stringify(problem));
}
