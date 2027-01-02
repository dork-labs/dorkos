import { useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { signinTarget } from '@dorkos/shared/notification-schemas';
import { useRegisteredAgents } from '@/layers/entities/mesh';
import { useAccountWaits } from '@/layers/entities/runtime';
import { useAccountUsage, useClaudeAccounts } from '@/layers/shared/model';
import { recoveryToastCopy } from '../lib/recovery-toast';

const NONE: readonly string[] = [];

/**
 * Says "Work is signed in again. 4 agents picked up where they stopped." once,
 * when an account this window saw signed out is signed in again (DOR-3115).
 *
 * The count is who waited on the account, read while it was out. The same
 * recovery wakes their runs on the server (`wakeAccountWaits`), so they start
 * at once and stop waiting. Nothing is said on first load, for
 * an account never seen signed out here, when nobody waited on it, or when a
 * saved API key ended the warning: that account is still signed out.
 *
 * @param dead - The sign-in subjects signed out now, as the banner reads them.
 * @param endedByKey - The subjects whose warning a saved API key ended.
 */
export function useSigninRecoveryToast(
  dead: readonly string[],
  endedByKey: readonly string[] = NONE
): void {
  const { nameFor } = useClaudeAccounts();
  // Only while an account is out: that is when its id is needed.
  const usage = useAccountUsage('claude-code', { fetch: dead.length > 0 });
  const waits = useAccountWaits(dead.length > 0);
  const anyWaiting = (waits?.accounts.length ?? 0) > 0;
  const { data: agents } = useRegisteredAgents(undefined, dead.length > 0 && anyWaiting);
  const listed = useMemo(() => new Set((agents?.agents ?? []).map((agent) => agent.id)), [agents]);

  /** Agents waiting on each signed-out subject, as last read while it was out. */
  const waiting = useRef(new Map<string, number>());
  /** The subjects signed out at the last render; `null` before the first. */
  const before = useRef<readonly string[] | null>(null);

  useEffect(() => {
    if (!waits || (anyWaiting && !agents)) return;
    for (const subject of dead) {
      const root = signinTarget(subject).accountRoot;
      const accountId = root ? usage.byPath.get(root)?.accountId : undefined;
      if (!accountId) continue;
      const ids = waits.accounts.find((account) => account.accountId === accountId)?.agentIds;
      // An agent the registry no longer lists is left out, as the banner does.
      waiting.current.set(subject, (ids ?? []).filter((id) => listed.has(id)).length);
    }
  }, [dead, waits, anyWaiting, agents, listed, usage]);

  useEffect(() => {
    const previous = before.current;
    before.current = dead;
    if (!previous) return;
    for (const subject of previous) {
      if (dead.includes(subject)) continue;
      const count = waiting.current.get(subject) ?? 0;
      waiting.current.delete(subject);
      if (endedByKey.includes(subject)) continue;
      const root = signinTarget(subject).accountRoot;
      const copy = root ? recoveryToastCopy(nameFor(root), count) : null;
      if (copy) toast.success(copy.title, { description: copy.description });
    }
  }, [dead, endedByKey, nameFor]);
}
