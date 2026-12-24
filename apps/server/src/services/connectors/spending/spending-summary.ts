/**
 * What the Spending block reads (spec DOR-4204 §2.1): the limit, the prices
 * and this month's meter, amounts as micro-unit strings. Shared by the read
 * door (`spending-read-capability.ts`) and the writes that answer it
 * (`spending-write-capabilities.ts`).
 *
 * @module services/connectors/spending/spending-summary
 */
import type { SpendingSummary } from '@dorkos/shared/connector-spending';

import {
  SPENDING_LIMIT_MAX_MICRO,
  SpendingMeterUnreadableError,
  nextMonthStart,
  type SpendingStore,
} from './spending-store.js';
import { SPEND_CURRENCY } from './spend-copy.js';

/**
 * The summary as of `now`. A meter that can't be read answers
 * `meterReadable: false` and leaves the meter's fields out.
 *
 * @param spending - The store.
 * @param now - The time the month is read at.
 */
export function spendingSummary(spending: SpendingStore, now: Date): SpendingSummary {
  const limitMicro = spending.limit();
  const base = {
    currency: SPEND_CURRENCY,
    limitMicro: limitMicro === null ? null : String(limitMicro),
    maxMicro: String(SPENDING_LIMIT_MAX_MICRO),
    resetsAt: nextMonthStart(now).toISOString(),
    prices: Object.fromEntries(
      Object.entries(spending.prices()).map(([toolkit, micro]) => [toolkit, String(micro)])
    ),
  };
  try {
    const meter = spending.meter();
    return {
      ...base,
      meterReadable: true,
      month: meter.month,
      usedMicro: String(meter.usedMicro),
      leftMicro: limitMicro === null ? null : String(Math.max(0, limitMicro - meter.usedMicro)),
      overMicro: limitMicro === null ? null : String(Math.max(0, meter.usedMicro - limitMicro)),
      approximate: meter.estimated || meter.unknownRuns > 0,
      byApp: meter.byApp.map((share) => ({ ...share, amountMicro: String(share.amountMicro) })),
    };
  } catch (error) {
    if (!(error instanceof SpendingMeterUnreadableError)) throw error;
    return { ...base, meterReadable: false };
  }
}
