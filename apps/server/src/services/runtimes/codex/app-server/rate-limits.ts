/**
 * Codex account rate limits on app-server: `account/rateLimits/read` and the
 * sparse `account/rateLimits/updated`, reshaped for the account usage ledger
 * (spec `codex-app-server-transport` §7 "Usage").
 *
 * @module services/runtimes/codex/app-server/rate-limits
 */

import {
  codexObservations,
  type LedgerObservation,
  type LedgerWindowObservation,
} from '@dorkos/shared/account-usage';
import { recordCodexAccountUsage } from '../account-usage.js';

/**
 * One `RateLimitSnapshot` (camelCase, app-server) in the rollout's snake_case
 * shape, which `codexObservations` already reads.
 *
 * @param snapshot - From `account/rateLimits/read` or `…/updated`.
 * @internal Exported for testing.
 */
export function rateLimitsToRolloutShape(snapshot: unknown): Record<string, unknown> | null {
  if (typeof snapshot !== 'object' || snapshot === null) return null;
  const s = snapshot as Record<string, unknown>;
  if (s.limitId != null && (typeof s.limitId !== 'string' || !s.limitId)) return null;
  const windowOf = (w: unknown) => {
    if (typeof w !== 'object' || w === null) return null;
    const win = w as { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown };
    if (
      !Number.isFinite(win.usedPercent) ||
      !Number.isSafeInteger(win.windowDurationMins) ||
      Number(win.windowDurationMins) <= 0
    )
      return null;
    if (
      win.resetsAt != null &&
      (typeof win.resetsAt !== 'number' ||
        !Number.isFinite(new Date(win.resetsAt * 1000).getTime()))
    )
      return null;
    return {
      used_percent: win.usedPercent,
      window_minutes: win.windowDurationMins,
      resets_at: win.resetsAt,
    };
  };
  const credits = s.credits as
    { hasCredits?: unknown; unlimited?: unknown; balance?: unknown } | null | undefined;
  return {
    limit_id: s.limitId ?? null,
    limit_name: s.limitName ?? null,
    primary: windowOf(s.primary),
    secondary: windowOf(s.secondary),
    plan_type: s.planType ?? null,
    rate_limit_reached_type:
      typeof s.rateLimitReachedType === 'string' && s.rateLimitReachedType
        ? s.rateLimitReachedType
        : null,
    ...(credits
      ? {
          credits: {
            has_credits: credits.hasCredits,
            unlimited: credits.unlimited,
            balance: credits.balance,
          },
        }
      : {}),
  };
}

/** A model has one ledger key even when its primary and secondary windows differ. */
function sameMeasurement(a: LedgerWindowObservation, b: LedgerWindowObservation): boolean {
  return (
    a.windowMinutes === b.windowMinutes && a.usedPct === b.usedPct && a.resetsAt === b.resetsAt
  );
}

/** Retain one bucket for the terminal decision and for placing sparse rejections. */
class RateLimitBucket {
  private readonly snapshot: Record<string, unknown> = {};
  private pendingRejectionAt?: string;
  windows: LedgerWindowObservation[] = [];

  observe(supplied: Record<string, unknown>, initialReadAt?: Date): LedgerObservation[] {
    // The initial request may finish after a rolling update. Only fill missing fields.
    const fresh: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(supplied)) {
      if (value != null && (!initialReadAt || this.snapshot[field] == null)) fresh[field] = value;
    }
    Object.assign(this.snapshot, fresh);
    const observedAt = (initialReadAt ?? new Date()).toISOString();
    const { limit_id, limit_name } = this.snapshot;
    const delta = codexObservations(
      { ...fresh, limit_id, limit_name, rate_limit_reached_type: null },
      observedAt,
      'rollout'
    );
    const rejectedAt = fresh.rate_limit_reached_type
      ? observedAt
      : initialReadAt
        ? this.pendingRejectionAt
        : undefined;
    if (!fresh.primary && !fresh.secondary && !rejectedAt) return delta;
    const targets = codexObservations(this.snapshot, observedAt, 'rollout').filter(
      (o): o is LedgerWindowObservation => 'key' in o
    );
    this.pendingRejectionAt = targets.length === 0 ? rejectedAt : undefined;
    // Choose the rejected window from the whole bucket. Only a new measurement
    // carries a percentage. The ledger keeps a separate time for a status alone.
    const readings: LedgerObservation[] = [];
    const windows: LedgerWindowObservation[] = [];
    for (const target of targets) {
      const prior = this.windows.find((w) => w.key === target.key);
      let measured = delta.find(
        (o): o is LedgerWindowObservation => 'key' in o && o.key === target.key
      );
      if (measured && prior && target.key.startsWith('model:')) {
        if (!sameMeasurement(target, prior)) {
          // Both slots contribute to the effective model reading. If a late
          // read filled a gap, we first saw their combined value on arrival.
          measured = {
            ...target,
            status: null,
            observedAt: initialReadAt ? new Date().toISOString() : observedAt,
          };
        } else if (!sameMeasurement(target, measured)) {
          measured = undefined; // The unchanged winner wasn't measured again.
        }
      }
      if (measured) readings.push(measured);
      const current = measured ?? prior;
      if (!current) continue;
      if (!rejectedAt || target.status !== 'rejected' || (initialReadAt && !measured)) {
        windows.push(current);
        continue;
      }
      windows.push({ ...current, status: 'rejected' });
      if (measured && rejectedAt === observedAt) {
        measured.status = 'rejected';
      } else {
        const { key, resetsAt, windowMinutes } = current;
        readings.push({
          key,
          resetsAt,
          windowMinutes,
          status: 'rejected',
          observedAt: rejectedAt,
          source: 'rollout',
        });
      }
    }
    this.windows = windows;
    return readings.concat(delta.filter((o) => !('key' in o)));
  }
}

/** The initial read and sparse updates of one personal app-server process. */
export class ProcessRateLimits {
  private readonly buckets = new Map<string, RateLimitBucket>();

  constructor(private readonly accountHome: string) {}

  /** Prefer the metered buckets, filling gaps from the compatible single-bucket view. */
  seed(result: unknown, requestedAt: Date): void {
    const read = result as { rateLimits?: unknown; rateLimitsByLimitId?: unknown } | null;
    const byId = read?.rateLimitsByLimitId;
    if (byId && typeof byId === 'object' && !Array.isArray(byId)) {
      for (const [id, snapshot] of Object.entries(byId)) {
        if (!snapshot || typeof snapshot !== 'object' || (snapshot.limitId ?? id) !== id) continue;
        this.observe({ ...snapshot, limitId: id }, requestedAt);
      }
    }
    this.observe(read?.rateLimits, requestedAt);
  }

  /** Publish only the supplied measurements for this process's actual home. */
  observe(snapshot: unknown, initialReadAt?: Date): void {
    const supplied = rateLimitsToRolloutShape(snapshot);
    if (!supplied) return;
    const id = String(supplied.limit_id ?? 'codex');
    const bucket = this.buckets.get(id) ?? new RateLimitBucket();
    this.buckets.set(id, bucket);
    const readings = bucket.observe(supplied, initialReadAt);
    if (this.accountHome) recordCodexAccountUsage(readings, this.accountHome);
  }

  /** Account and model windows for the terminal session decision only. */
  current(): LedgerObservation[] {
    return Array.from(this.buckets.values()).flatMap((bucket) => bucket.windows);
  }
}
