/**
 * Where the home's channel hands `tools.list` and `tools.call` (spec
 * `space-computer-contract` §5.3, step W12, DOR-5291).
 *
 * The channel serves the two calls only for an agent computer the home's own
 * record proved, and passes on that record's id, the boot the connection's
 * first status named and the features both sides agreed, never anything the
 * computer sent about itself. The serving is the tools port's, through a server
 * startup registers here, so this front door imports no space code. With
 * nothing registered, a computer with no record, or a connection that has not
 * named its boot, the call fails as one the home could not answer.
 *
 * @module services/core/hub-relay/tools-receiver
 */
import type { RelayCall } from '@dorkos/shared/session-relay-agent-computer';
import type { AgentComputerFeature } from '@dorkos/shared/wire/features';

export { CallAbandoned } from '../computer-status/computer-calls.js';

/** A `tools.list` or `tools.call` as its frame carried it. */
export type WireToolsCall = Extract<RelayCall, { op: 'tools.list' | 'tools.call' }>;

/** The computer a call came on, as the home's own record and the connection name it. */
interface WireToolsCaller {
  /** The computer record's id, `dork:host:` and a ULID. */
  readonly hostId: string;
  /** The boot the connection's first status named. */
  readonly bootId: string;
  /** The call's own id, made on the computer. */
  readonly callId: string;
  /** The features both sides named on this connection. */
  readonly agreed: readonly AgentComputerFeature[];
  /** Take one of the computer's held places while the call waits on a person; `false` when all are taken. */
  readonly hold: () => boolean;
}

/** What serves the two calls: startup's composition over the tools port. */
export interface WireToolsServer {
  /**
   * Answer one call. Never throws for a refusal: the port's refusals are
   * `ok: false` outcomes inside a normal answer (security K4).
   *
   * @param call - The call.
   * @param signal - Aborts on the computer's `cancel`.
   * @param caller - The proven computer.
   */
  serve(call: WireToolsCall, signal: AbortSignal, caller: WireToolsCaller): Promise<unknown>;
}

let server: WireToolsServer | undefined;

/**
 * Register the server. Startup calls this once.
 *
 * @param next - The tools server, or `undefined` to forget it (tests).
 */
export function setWireToolsServer(next: WireToolsServer | undefined): void {
  server = next;
}

/**
 * Serve one tools call.
 *
 * @param call - The call.
 * @param signal - Aborts on the computer's `cancel`.
 * @param caller - The computer it came on.
 * @throws When nothing is registered, the computer has no record, or its boot is not known yet.
 */
export function serveTools(
  call: WireToolsCall,
  signal: AbortSignal,
  caller: {
    hostId: string | undefined;
    bootId: string | null;
    callId: string;
    agreed: readonly AgentComputerFeature[];
    hold: () => boolean;
  }
): Promise<unknown> {
  if (!server) throw new Error('No tools server is registered yet.');
  if (caller.hostId === undefined)
    throw new Error('A tools call came from a computer with no record.');
  if (caller.bootId === null)
    throw new Error('A tools call came before the computer named its boot.');
  return server.serve(call, signal, {
    hostId: caller.hostId,
    bootId: caller.bootId,
    callId: caller.callId,
    agreed: caller.agreed,
    hold: caller.hold,
  });
}
