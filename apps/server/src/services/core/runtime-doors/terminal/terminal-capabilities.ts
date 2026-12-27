/**
 * Opening and closing an embedded terminal, as the capabilities the mount serves
 * (DOR-4978, once hand routes):
 *
 * | Capability        | Path                        |
 * | ----------------- | --------------------------- |
 * | `terminal.create` | `POST /api/terminal`        |
 * | `terminal.close`  | `DELETE /api/terminal/{id}` |
 *
 * Opening one starts a shell in a folder DorkOS may use. Its socket
 * (`GET /api/terminal/{id}/socket`) attaches by the id alone, so the terminal is
 * tied to the sign-in or key that opened it (`callerFacts: ['credentialLifetime']`)
 * and closes when that ends (DOR-2969). A door that can't tie one opens none.
 *
 * A program's key opens one unasked only at Full autonomy; below it a person is asked
 * each time, on a card that names the key and the folder, and Read only is refused.
 *
 * Closing one is the explicit teardown a person's × on a terminal tab sends.
 * Idempotent: an id with no terminal answers `204` too.
 *
 * Anyone the session gate let in may do either, as on the hand routes (an agent
 * already has a shell here), now also through `dorkos call`. No MCP surface. A
 * network sign-in is still refused by the central network list before the mount
 * runs (`NETWORK_REFUSED_ROUTES`, `/api/terminal`).
 *
 * The terminals run on the computer side and are wired in by the composition
 * layer (`terminalDoorDeps`), so this front-door module imports no terminal code.
 *
 * @module services/core/runtime-doors/terminal/terminal-capabilities
 */
import { z } from 'zod';
import {
  CreateTerminalRequestSchema,
  CreateTerminalResponseSchema,
  type CreateTerminalRequest,
} from '@dorkos/shared/terminal-schemas';
import { quoteSummaryValue } from '@dorkos/shared/approval-text';
import { boundaryRefusal } from '@dorkos/shared/path-refusal';

import { BoundaryError } from '../../../../lib/boundary.js';
import { logger } from '../../../../lib/logger.js';
import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import { TERMINAL_TOOL_REFUSALS } from './terminal-refusals.js';

/** What opening and closing a terminal need. */
export interface TerminalDoorDeps {
  /**
   * Open a terminal and answer its id, or `'full'` when too many are open. `onDestroyed` runs
   * once, when the terminal is torn down.
   *
   * @throws BoundaryError when the folder is one DorkOS may not use.
   */
  readonly create: (
    request: CreateTerminalRequest,
    hooks: { onDestroyed: () => void }
  ) => Promise<{ id: string } | 'full'>;
  /** Tear one terminal down; nothing happens for an id with none. */
  readonly destroy: (id: string) => void;
}

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Opening and closing an embedded terminal, on `/api/terminal` (DOR-4978). */
    terminalDoorDeps?: TerminalDoorDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function terminalDoorDepsOf(deps: CapabilityDeps): TerminalDoorDeps {
  if (!deps.terminalDoorDeps) throw new Error('Terminals are unavailable.');
  return deps.terminalDoorDeps;
}

/** A refusal from the fixed table (`terminal-refusals.ts`). */
function refuse(code: keyof typeof TERMINAL_TOOL_REFUSALS): never {
  throw new CapabilityToolError({ code, error: TERMINAL_TOOL_REFUSALS[code].detail });
}

/** The folder a card names, from the parsed input the approval binds to. */
function cwdOf(input: unknown): string {
  return (input as CreateTerminalRequest).cwd;
}

/** `terminal.create`: start a shell in a folder, tied to the credential that asked. */
const createTerminalCapability = defineCapability({
  id: 'terminal.create',
  title: 'Open a terminal in a folder',
  description:
    'Starts a shell in `cwd` and answers its `id`. Attach to it with the WebSocket at ' +
    '`/api/terminal/{id}/socket`. Signing out the sign-in that opened it closes it. An API key ' +
    'below Full autonomy waits for a person to approve each one, a Read only key is refused, ' +
    'and lowering a key’s level closes the ones it opened. Served only where this computer ' +
    'runs terminals, and never to a sign-in on your network.',
  tier: 'act',
  area: null,
  areaNote: 'opening a terminal on this computer, where an agent already has a shell',
  // Only a key is asked about (`key-writes.ts`, `opensShell`), so only a key is bound and named.
  approvalBindsCaller: 'programs',
  approvalRequester: (deps, caller) =>
    caller.kind === 'program'
      ? (deps.directSendDeps?.programName(caller.keyId) ?? 'Program')
      : undefined,
  approvalDisplayFields: ['cwd'],
  approvalSentence: (input) =>
    `wants to open a terminal on this computer, in ${quoteSummaryValue(cwdOf(input))}. ` +
    'It can then run any command here.',
  // The sentence cuts a long folder short, so the card shows it whole.
  approvalViewDetail: (input) => {
    const cwd = cwdOf(input);
    return quoteSummaryValue(cwd) === JSON.stringify(cwd) ? undefined : cwd;
  },
  input: CreateTerminalRequestSchema,
  output: CreateTerminalResponseSchema,
  httpErrors: {
    400: {
      description:
        '`invalid_request`: the body failed its checks, or the folder’s path has a character ' +
        'paths can’t hold.',
    },
    403: {
      description:
        '`outside_boundary` (the folder is outside the ones DorkOS may use), `forbidden` ' +
        '(DorkOS may not read the folder, or the API key is Read only), `caller_unidentified` ' +
        '(an API key sent with an agent token DorkOS doesn’t know) or `not_from_network` ' +
        '(a sign-in on your network).',
    },
    429: { description: '`terminal_limit`: too many terminals are open; close one first.' },
    500: { description: '`internal_error`: the shell could not start.' },
  },
  surfaces: {
    http: {
      method: 'post',
      path: '/api/terminal',
      success: 201,
      callerFacts: ['credentialLifetime'],
    },
  },
  invoke: async (deps, request, context) => {
    const terminals = terminalDoorDepsOf(deps);
    // Asked before anything opens: a shell nothing would close must not start.
    const lifetime = context.request?.callerFacts?.credentialLifetime;
    if (!lifetime) refuse('TERMINAL_NOT_HERE');
    let untie = (): void => {};
    let opened: Awaited<ReturnType<TerminalDoorDeps['create']>>;
    try {
      opened = await terminals.create(request, { onDestroyed: () => untie() });
    } catch (err) {
      if (err instanceof BoundaryError) throw new CapabilityToolError(boundaryRefusal(err));
      logger.error('[terminal] POST / failed', { err });
      return refuse('TERMINAL_OPEN_FAILED');
    }
    if (opened === 'full') return refuse('TERMINAL_LIMIT');
    const { id } = opened;
    // The socket attaches by this id alone, so ending the credential that made the terminal
    // must end it (DOR-2969); a terminal torn down first says so.
    untie = lifetime.closeWith(() => terminals.destroy(id), 'terminal');
    return { id };
  },
});

/** `terminal.close`: close one embedded terminal by its id. */
const closeTerminalCapability = defineCapability({
  id: 'terminal.close',
  title: 'Close a terminal',
  description:
    'Close one embedded terminal on this computer by its id, ending its shell. Closing one ' +
    'that is already gone answers the same.',
  tier: 'act',
  area: null,
  areaNote: 'closing a terminal on this computer, where an agent already has a shell',
  input: z.object({ id: z.string().describe('The terminal’s id, from opening it.') }),
  output: z.null(),
  surfaces: { http: { method: 'delete', path: '/api/terminal/{id}', success: 204 } },
  invoke: async (deps, { id }) => {
    terminalDoorDepsOf(deps).destroy(id);
    return null;
  },
});

/** Opening and closing a terminal, on `/api/terminal` wherever the terminals run. */
export const terminalDomain: CapabilityDomain = {
  name: 'terminal',
  assertDeps: terminalDoorDepsOf,
  capabilities: [createTerminalCapability, closeTerminalCapability],
};
