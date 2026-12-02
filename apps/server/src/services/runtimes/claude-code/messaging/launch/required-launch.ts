/** Enforce durable recovery authority at the common Claude launch boundary. */
import { resolve, join } from 'node:path';
import { folderSettingsFiles } from '../credits-launch.js';
import type { RequiredRoomLaunch } from '../../../../rooms/reseat/required-launch-store.js';
import type { FailedSeatLedger } from '../../../../rooms/reseat/failed-seat-ledger.js';
import { projectOfFolder } from '../../../../core/usage/account-eligibility.js';
import { resolveLaunchAccountRoot } from '../../claude-config-dir.js';
import { envBillsPerToken } from '../per-token-billing.js';
import { routeEnvironment } from './launch-billing.js';

/** Server-private authority supplied by the runtime's exact settings owner. */
export interface RequiredLaunchReader {
  forSession(sessionId: string): RequiredRoomLaunch | null;
  hasOwnedAttempt(sessionId: string): boolean;
  /** Failed room chats an earlier process recorded; absent means none can be restored. */
  readonly failures?: Pick<FailedSeatLedger, 'restore'>;
}
export type RequiredLaunchOwner = () => RequiredLaunchReader;

/** Uncomposed/private adapters cannot certify that a session is unconstrained. */
export function unknownRequiredLaunchOwner(): never {
  throw new Error('Recovery launch authority is unavailable.');
}

/** Fresh canonical/lifecycle check shared by launches and retained-process appends. */
export function readRequiredClaudeLaunch(
  sessionId: string,
  owner?: RequiredLaunchOwner
): RequiredRoomLaunch | null {
  const store = (owner ?? unknownRequiredLaunchOwner)();
  const requirement = store.forSession(sessionId);
  if (!requirement) return null;
  if (requirement.destinationSessionId !== sessionId)
    throw new Error('This recovery alias requires its canonical chat.');
  if (
    requirement.state === 'refused' ||
    (requirement.state === 'pending' && !store.hasOwnedAttempt(sessionId))
  ) {
    throw new Error('This recovery needs a new guarded handoff attempt.');
  }
  return requirement;
}

/** Required root never goes through a fallback ladder; current policy must still admit it. */
export async function requiredClaudeRoot(input: {
  sessionId: string;
  sessionRoot?: string;
  hintId?: string;
  agentAccountId?: string;
  agentId?: string;
  cwd: string;
  requiredLaunches?: RequiredLaunchOwner;
}): Promise<{ root: string; requirement: RequiredRoomLaunch | null }> {
  const requirement = readRequiredClaudeLaunch(input.sessionId, input.requiredLaunches);
  if (requirement) {
    if (input.sessionRoot && resolve(input.sessionRoot) !== requirement.root)
      throw new Error('Recovery account changed.');
    // No unregistered/default-root guess: a named account must resolve to the
    // same root under current project and sign-in policy, with no fallback.
    if (input.agentAccountId && input.agentAccountId !== requirement.accountId) {
      const pin = resolveLaunchAccountRoot({
        hintId: input.agentAccountId,
        project: await projectOfFolder(input.cwd),
      });
      if (!pin.ok || resolve(pin.root) !== requirement.root)
        throw new Error('Recovery conflicts with the current account pin.');
    }
    if (!requirement.accountId) throw new Error('Recovery account identity is unknown.');
    const allowed = resolveLaunchAccountRoot({
      hintId: requirement.accountId,
      project: await projectOfFolder(input.cwd),
    });
    if (!allowed.ok || resolve(allowed.root) !== requirement.root)
      throw new Error('Recovery account is not allowed.');
    return { root: requirement.root, requirement };
  }
  if (input.sessionRoot !== undefined) return { root: input.sessionRoot, requirement: null };
  const launch = resolveLaunchAccountRoot({
    hintId: input.hintId,
    agentAccountId: input.agentAccountId,
    agentId: input.agentId,
    project: await projectOfFolder(input.cwd),
  });
  if (!launch.ok) throw launch.error;
  return { root: launch.root, requirement: null };
}

/** Compare final SDK configuration before any model or SDK process effect. */
export function enforceRequiredClaudeConfiguration(
  requirement: Pick<RequiredRoomLaunch, 'runtime' | 'root' | 'inference' | 'billing'> | null,
  root: string,
  credits: boolean,
  environment: Readonly<Record<string, string | undefined>>,
  final?: { cwd: string; settings: unknown }
): void {
  if (!requirement) return;
  const merged = finalRecoveryEnvironment(root, credits, environment, final);
  if (
    requirement.runtime !== 'claude-code' ||
    resolve(root) !== requirement.root ||
    (credits ? 'credits' : 'own-account') !== requirement.inference ||
    (envBillsPerToken(merged) ? 'per-token' : 'subscription') !== requirement.billing
  ) {
    throw new Error('The recovery account or billing choice cannot be preserved.');
  }
}

/** Positive route attestation for a previous SDK turn; unsupported normal launches stay unclassified. */
export function validatedRecoveryRoute(
  root: string,
  credits: boolean,
  environment: Readonly<Record<string, string | undefined>>,
  final?: { cwd: string; settings: unknown }
): { root: string; inference: 'credits' | 'own-account' } | undefined {
  try {
    finalRecoveryEnvironment(root, credits, environment, final);
    return { root: resolve(root), inference: credits ? 'credits' : 'own-account' };
  } catch {
    return undefined;
  }
}

function finalRecoveryEnvironment(
  root: string,
  credits: boolean,
  environment: Readonly<Record<string, string | undefined>>,
  final?: { cwd: string; settings: unknown }
): Record<string, string | undefined> {
  return routeEnvironment(
    environment,
    credits,
    final ? [join(root, 'settings.json'), ...folderSettingsFiles(final.cwd)] : [],
    final?.settings
  );
}
