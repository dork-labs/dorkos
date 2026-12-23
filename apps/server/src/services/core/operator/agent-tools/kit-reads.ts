/**
 * The home's half of the two computer-side kit reads (spec
 * `computer-side-starts-alone` §5.9, step C15): `get_session_count` and
 * `accounts_probe` resolve their caller, folder and account here, then read
 * through the bag's kit runner. A call from the external `/mcp` server stays
 * home-only, and a bag with no runner reads in this process as before.
 *
 * Both stay home-run: the bag's runner is the home's own, and neither is sent
 * to an agent computer as `kit.call` (`kit-wiring.ts`), since the folder is
 * the home's. That holds until the computer resolves the folder from its own
 * placement.
 *
 * @module services/core/operator/agent-tools/kit-reads
 */
import {
  AccountProbeReadingSchema,
  ChatCountReadingSchema,
  KIT_READ_IDS,
  type AccountProbeReading,
  type ChatCountReading,
  type KitCallContext,
} from '@dorkos/shared/computer-kit';
import type { z } from 'zod';
import type { CapabilityDeps } from '../../capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../capabilities/registry.js';

/** The reads a call makes through the kit runner, when it makes them there. */
export interface KitReads {
  /** Count the chats in a resolved folder. */
  countChats?(cwd: string): Promise<ChatCountReading>;
  /** Read the account at a resolved folder, writing nothing. */
  readAccountProbe?(root: string, accountId: string): Promise<AccountProbeReading>;
}

/**
 * The plain context a kit read carries, as `kitCallContext` in
 * `capabilities/kit/kit-capabilities.ts` builds it: the agent only while its
 * identity is live, and the chat's folder. Spelled here because this domain may
 * not import that module (the import boundary).
 */
function readContextOf(deps: CapabilityDeps, context: CapabilityHandlerContext): KitCallContext {
  const identity = context.identity && !context.identity.inactive ? context.identity : undefined;
  const agentId = identity ? deps.kit?.agentIdForPath?.(identity.agentPath) : undefined;
  return {
    ...(agentId !== undefined ? { agentId } : {}),
    ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
    callerFacts: {
      ...(identity ? { agentPath: identity.agentPath, agentName: identity.displayName } : {}),
      ...(context.cwd !== undefined ? { cwd: context.cwd } : {}),
    },
  };
}

/**
 * The kit reads for one call: none on the external server, or where the bag's
 * runner does not run them.
 *
 * @param deps - The capability bag, for its kit runner.
 * @param context - Who the registry verified is calling.
 */
export function kitReadsOf(deps: CapabilityDeps, context: CapabilityHandlerContext): KitReads {
  const runner = deps.kit?.runner;
  if (!runner || context.mcpServer === 'external') return {};
  const read = <S extends z.ZodType>(id: string, schema: S) =>
    runner.runs(id)
      ? async (input: unknown): Promise<z.infer<S>> => {
          const outcome = await runner.call(
            id,
            input,
            readContextOf(deps, context),
            context.signal
          );
          if (!outcome.ok) throw new Error(outcome.message);
          return schema.parse(outcome.output);
        }
      : undefined;
  const count = read(KIT_READ_IDS.chatCount, ChatCountReadingSchema);
  const probe = read(KIT_READ_IDS.accountProbe, AccountProbeReadingSchema);
  return {
    ...(count ? { countChats: (cwd: string) => count({ cwd }) } : {}),
    ...(probe
      ? { readAccountProbe: (root: string, accountId: string) => probe({ root, accountId }) }
      : {}),
  };
}
