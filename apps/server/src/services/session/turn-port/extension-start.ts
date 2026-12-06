import { TurnStartRequestSchema, type TurnStartRequest } from '@dorkos/shared/turn-port';
import type { InterruptReceipt } from '@dorkos/shared/schemas';
import type {
  ExtensionStartBindingBirth,
  ExtensionStartReceipts,
  VerifiedExtensionStart,
} from '../../core/runtime-seam/extension-start/receipt.js';
import type { HandOverResult } from './computer-face.js';
import { stopRunTurn } from './run-events.js';

type Destination = Pick<VerifiedExtensionStart, 'spaceId' | 'computerId'>;
type Reply = {
  start: VerifiedExtensionStart;
  outcome: 'pending' | 'consumed' | 'revoked';
  handover?: HandOverResult;
};

/** Independent destination evidence for this computer's private port. */
export interface ExtensionStartDestination {
  current(): Destination | undefined;
  receipts: ExtensionStartReceipts;
}

/** A receipt decides chat creation. The ordinary handover still describes turn admission. */
export interface ExtensionStartHandover {
  current(): Destination | undefined;
  send(request: TurnStartRequest, start: VerifiedExtensionStart): Promise<Reply>;
  retire(
    start: VerifiedExtensionStart
  ): Promise<{ start: VerifiedExtensionStart; outcome: Reply['outcome'] | 'withdrawn' }>;
  stop(
    start: VerifiedExtensionStart,
    mode: 'interrupt' | 'receipt-only'
  ): Promise<{ start: VerifiedExtensionStart; receipt: InterruptReceipt } | undefined>;
}

/** Prepare one exact first bind on the ordinary computer launch path. */
export function extensionStartHandover(
  local: ExtensionStartDestination,
  handOver: (
    request: TurnStartRequest,
    source: { extensionStart: ExtensionStartBindingBirth }
  ) => Promise<HandOverResult>
): ExtensionStartHandover {
  const matches = (start: VerifiedExtensionStart) => {
    const now = local.current();
    return now?.spaceId === start.spaceId && now.computerId === start.computerId;
  };
  return {
    current: () => local.current(),
    async stop(offer, mode) {
      const start = { ...offer };
      const owns = () => matches(start) && local.receipts.outcome(start) === 'consumed';
      if (!owns()) return undefined;
      const saved = local.receipts.stopped(start);
      if (saved) return { start, receipt: saved };
      if (mode !== 'interrupt') return undefined;
      // A continuation has its own run ID. Never stop by chat or by its current owner.
      const result = await stopRunTurn(start.runId);
      if (!result || !owns()) return undefined;
      const receipt = local.receipts.confirmStop(start, result);
      return receipt ? { start, receipt } : undefined;
    },
    async retire(offer) {
      const start = { ...offer };
      if (!matches(start)) return { start, outcome: 'pending' };
      const outcome = local.receipts.retire(start);
      return { start, outcome: outcome === 'conflict' || !matches(start) ? 'pending' : outcome };
    },
    async send(input, offer) {
      const start = { ...offer };
      const request = TurnStartRequestSchema.parse(input);
      if (
        !matches(start) ||
        request.origin.kind !== 'extension-start' ||
        request.room ||
        request.chatBox ||
        request.newDirectChat ||
        request.sessionId !== start.sessionId ||
        request.runId !== start.runId ||
        request.attempt !== 1 ||
        request.attempt !== start.attempt
      )
        return { start, outcome: 'pending' };

      const offered = local.receipts.offer(start);
      if (offered === 'conflict') return { start, outcome: 'pending' };
      if (offered !== 'offered') return { start, outcome: offered };
      const handover = await handOver(request, {
        extensionStart: local.receipts.binding(start, () => matches(start)),
      });
      if (!matches(start)) return { start, outcome: 'pending' };
      return { start, handover, outcome: local.receipts.outcome(start) ?? 'pending' };
    },
  };
}
