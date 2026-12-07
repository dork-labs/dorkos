/**
 * Boot wiring for program claims (DOR-5463): the service, the claim doors'
 * deps, and the sweep that ends a claim whose program went quiet for two hours
 * or whose key no longer works. It runs once at boot and then on a timer, so a
 * key turned off or expired, which tells nobody, has its claims ended by the
 * next sweep at the latest. A revoke ends them at once (`startup/programs.ts`).
 *
 * @module services/conversations/claims/program-claim-wiring
 */
import type { Db } from '@dorkos/db';
import { logger } from '../../../lib/logger.js';
import type { RecordAuditInput } from '../../record/audit/audit-trail.js';
import type { CapabilityDeps } from '../../core/capabilities/capability-definition.js';
import { ProgramClaimService } from './program-claim-service.js';

/** How often the sweep runs. */
export const PROGRAM_CLAIM_SWEEP_MS = 10 * 60 * 1000;

/** What {@link wireProgramClaims} hands back. */
export interface ProgramClaimWiring {
  /** The service. */
  service: ProgramClaimService;
  /** What the claim doors need. */
  capabilityDeps: NonNullable<CapabilityDeps['programClaimDeps']>;
  /** Stop the sweep. */
  stop(): void;
}

/**
 * Build the program claim service and start its sweep.
 *
 * @param deps - The database, which keys still work, and the audit writer.
 */
export function wireProgramClaims(deps: {
  db: Db;
  liveKeys: (keyIds: readonly string[]) => ReadonlySet<string>;
  audit: (input: RecordAuditInput) => void;
}): ProgramClaimWiring {
  const service = new ProgramClaimService(deps);
  const sweep = () => {
    try {
      const ended = service.sweep();
      if (ended > 0) logger.info('[program-claims] Ended stale claims', { count: ended });
    } catch (err) {
      logger.warn('[program-claims] The sweep failed', {
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  };
  sweep();
  const timer = setInterval(sweep, PROGRAM_CLAIM_SWEEP_MS);
  timer.unref();
  return {
    service,
    capabilityDeps: { service },
    stop: () => clearInterval(timer),
  };
}
