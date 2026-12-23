/**
 * The shapes a home's connection to a computer is given and keeps
 * (`computer-connection.ts`): its socket, its signer, its options, and what
 * it holds for each pending request and open stream.
 *
 * @module services/core/hub-relay/connection-types
 */
import type {
  RelayComputerFrame,
  RelayError,
  RelayRequest,
  RelayResultBody,
  RelayResultOp,
  RelayVersionRange,
} from '@dorkos/shared/session-relay';
import type { LinkedComputer } from './computer-store.js';
import type { AgentComputerHomeOptions } from './agent-computer-hello.js';
import type { HubComputerConnection } from './computer-connection.js';

/**
 * The hub's long-lived signing key and its origin, injected so this module
 * never reads a key itself. The key signs relay transcripts and nothing else.
 */
export interface HubRelaySigner {
  /** Sign bytes with the hub's Ed25519 key. */
  sign(data: Uint8Array): Buffer | Uint8Array;
  /** The hub's origin as computers pin it (`https://…`, no path). */
  origin: string;
}

/** The few things the connection needs from a server-side WebSocket. */
export interface HubRelaySocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', listener: (data: unknown, isBinary?: boolean) => void): void;
  on(event: 'close', listener: () => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
}

/** A request answered by one `result`: every request but opening a stream. */
export type RelayCallRequest = Exclude<RelayRequest, { op: 'session.stream' }>;

/** A request's outcome: the checked answer body, or why there is none. */
export type RelayCallResult<Op extends RelayResultOp = RelayResultOp> =
  { ok: true; body: RelayResultBody<Op> } | { ok: false; error: RelayError };

/** One frame of a durable session stream, as the computer relays it. */
export type RelayStreamFrame = Extract<RelayComputerFrame, { type: 'stream.frame' }>['frame'];

/** What a connection is told and given. */
export interface HubComputerConnectionOptions extends AgentComputerHomeOptions {
  /** The upgraded socket. */
  socket: HubRelaySocket;
  /** The linked computer the dial's secret belongs to, with its record's id when it has one. */
  computer: Pick<LinkedComputer, 'computerId' | 'computerKey' | 'hostId'>;
  /** The hub's signing key and origin. */
  signer: HubRelaySigner;
  /** Called once, when the computer's `finish` verifies. */
  onOpen?: (connection: HubComputerConnection) => void;
  /** Called once, when the connection ends for any reason. */
  onClose?: (connection: HubComputerConnection) => void;
  /** Override for tests. */
  requestTimeoutMs?: number;
  /** Override for tests; defaults to this build's versions. */
  versions?: RelayVersionRange;
}

/** One request waiting for its answer. */
export interface PendingRequest {
  /** Check a `result` body against the request's answer: the body, or `null`. */
  parse: (body: unknown) => unknown;
  resolve: (result: { ok: true; body: unknown } | { ok: false; error: RelayError }) => void;
  /** Its timeout; none for a request that waits for its answer or the end (`kit.call`). */
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** One open stream, a chat's or a read's. */
export interface OpenStream {
  /** The id of the request that opened it, which an `error` refusing it names. */
  requestId: string;
  onFrame: (frame: RelayStreamFrame) => void;
  onEnd: (error?: RelayError) => void;
  /** Whether it is a read answered in parts, which has places of its own. */
  answered?: boolean;
}
