/**
 * What the computer's relay dialer (`relay-dialer.ts`) is handed: the socket
 * it dials with, the server that answers relayed requests, and the facts and
 * listeners it reads.
 *
 * @module services/core/session-relay/dialer/relay-dialer-types
 */
import type { KeyObject } from 'node:crypto';
import type {
  RelayComputerFrame,
  RelayDevice,
  RelayError,
  RelayWebFrame,
} from '@dorkos/shared/session-relay';
import type { RelayPin } from '../pin-store.js';
import type { RelayHomeRefusal } from './relay-backoff.js';
import type { RelayLinkState } from '../relay-presence.js';
import type { ComputerReportSource } from '../wire-clients/status-reporter.js';
import type { AgentComputerReadServer } from '../agent-computer-server.js';
import type { AgentSyncServer } from '../agent-sync/agent-sync-server.js';
import type { ComputerRules } from '../rules-copy/computer-rules.js';
import type { PauseConfigFrame } from '@dorkos/shared/wire/pause-config';
import type { TurnRequestFrame } from '@dorkos/shared/wire/turns';
import type { KitServer } from '../wire-clients/kit-server.js';
import type { OutboxSender } from '../wire-clients/outbox/outbox-sender.js';
import type { RunnerLeases } from '../runner-lease/runner-leases.js';

/** The few things the dialer needs from a WebSocket, so tests can stand in for one. */
export interface RelaySocket {
  send(text: string): void;
  /** Bytes queued but not yet written to the network (`ws` keeps this). */
  readonly bufferedAmount: number;
  close(code?: number, reason?: string): void;
  on(event: 'open', listener: () => void): void;
  on(event: 'message', listener: (data: unknown, isBinary?: boolean) => void): void;
  on(event: 'close', listener: () => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  /** The home answered the upgrade with this HTTP status instead of a WebSocket. */
  on(event: 'refused', listener: (status: number) => void): void;
}

/** What answers the requests a relay connection carries (the relayed caller's adapter). */
export interface RelayRequestServer {
  /** The features this computer serves, advertised in `hello`. */
  features(): readonly string[];
  /**
   * Handle one inner frame from the hub: a request, or closing a stream.
   *
   * @param frame - The frame, already opened and parsed.
   * @param emit - Send a frame back to the hub over this connection.
   */
  handle(frame: RelayWebFrame, emit: (frame: RelayComputerFrame) => void): void;
  /** The connection ended: stop every stream it opened. */
  closeAll(): void;
  /**
   * Stop one stream from this side, telling the hub why with one `stream.end`.
   * Returns `false` when no such stream is open, so the caller sends the end.
   *
   * @param streamId - The stream to stop.
   * @param error - What to tell the hub.
   */
  endStream(streamId: string, error: RelayError): boolean;
}

/** What the dialer reads and calls. */
export interface RelayDialerDeps {
  /** The pin, or `null` when the relay is off. */
  readPin: () => RelayPin | null;
  /** Whether an owner account exists. */
  ownerExists: () => boolean;
  /** This computer's long-lived signing key. May throw; a throw means no dial. */
  computerKey: () => KeyObject;
  /** This build's DorkOS version. */
  appVersion: string;
  /** Answers relayed requests. */
  server: RelayRequestServer;
  /**
   * Answers an agent-computer pin's reads and raw streams (step W8); named in
   * `hello` only on such a pin. None, no reads.
   */
  reads?: AgentComputerReadServer;
  /**
   * Keeps an agent-computer pin's copies of its agents' facts (step W11);
   * named in `hello` only on such a pin. None, no copies.
   */
  agents?: Pick<AgentSyncServer, 'features' | 'handle'>;
  /**
   * Keeps an agent-computer pin's signed rules copies (step W10): `rules.put`,
   * `rules.drop` and a status answer's renewals. None, no copies.
   */
  rules?: Pick<ComputerRules, 'features' | 'handle' | 'renew'>;
  /**
   * Takes the whole start of a turn (`turn.start` under `turn.start.run`, step
   * W15), after its rules copy, and its stop, answers and chats' end (W16);
   * and an agent's pause and resume and the config notice, for the computer
   * face (W19, `PauseConfigServed` in `wire-clients/hub-served.ts`).
   * Composed by the computer entry (W20); none, the dialer names no turn
   * feature and every such request is refused by name.
   */
  turns?: {
    features(): readonly string[];
    handle(
      frame: TurnRequestFrame | PauseConfigFrame,
      emit: (frame: RelayComputerFrame) => void
    ): void;
  };
  /**
   * This computer's runner leases (step W18): named in `hello` and in each
   * status, renewed only by a status answer, and the gate every `turn.start`
   * passes. None, no lease is held and no lease feature is named.
   */
  leases?: Pick<RunnerLeases, 'features' | 'apply' | 'now' | 'held' | 'holds' | 'stopped'>;
  /**
   * Runs the home's kit calls on an agent-computer pin (step W13); named in
   * `hello` only on such a pin. None, no kit.
   */
  kit?: Pick<KitServer, 'features' | 'connect'>;
  /**
   * Sends this computer's facts and records (W14) once the home answered a
   * connection's first status, and names the reports it sends in `hello`.
   * Composed by the computer entry (W20); none, nothing is named or sent.
   */
  outbox?: Pick<OutboxSender, 'attach' | 'detach'> & { features(): readonly string[] };
  /** Open a WebSocket to `url` with these headers. */
  connect: (url: string, headers: Record<string, string>) => RelaySocket;
  /** The clock; injectable for tests. */
  now?: () => number;
  /** A number in [0, 1) for the backoff's jitter; injectable for tests. */
  random?: () => number;
  /** Told each time the connection opens or ends, or the hub's viewer count changes. */
  onLinkState?: (state: RelayLinkState) => void;
  /** Told the device each request names, before the request is served. */
  onDevice?: (device: RelayDevice) => void;
  /** Told once when dials start failing with a refusal from the home, and again only after a new kind. */
  onHomeProblem?: (problem: RelayHomeRefusal) => void;
  /** Told on every dial the home's address refused (401, or a home that failed the pinned key). */
  onRefusedDial?: () => void;
  /**
   * Told when the home refused the relay secret: because it signed everyone
   * out (409), so re-key with this computer's own key, or because it does not
   * know it (401), which matters only while a re-key is pending
   * (`./relay-rekey.ts`). Never awaited; the next dial reads the pin again.
   */
  onRekeyNeeded?: (status: 401 | 409) => void;
  /** What this computer reports in `computer.status`, read per connection; none, no status. */
  report?: () => ComputerReportSource | null;
}
