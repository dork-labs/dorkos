/**
 * The one writer for moving approval pins without a person's click: an
 * update that only adds places (`places-only-update.ts`, DOR-4282) and an
 * update a person approved on its card (`update-carry.ts`, DOR-4987). Each
 * move is one config write, one config-write log line and one audit line per
 * moved pin, so every pin DorkOS moves on its own is on the record the same
 * way.
 *
 * @module services/extensions/pin/pin-moves
 */
import type { AuditChange } from '@dorkos/shared/audit-schemas';
import { auditTrail, recordAudit } from '../../record/audit/audit-trail.js';
import { configManager } from '../../core/config-manager.js';
import { logConfigWrite } from '../../core/operator/config-write.js';
import { logger } from '../../../lib/logger.js';
import type { UserConfig } from '@dorkos/shared/config-schema';

/** The stored `extensions` section. */
type ExtensionsConfig = UserConfig['extensions'];

/** One moved pin, for its audit line. */
export interface PinMoveAudit {
  /** The extension id. */
  id: string;
  /** What changed: at least the digest. */
  change: AuditChange[];
}

/**
 * Write one set of pin moves.
 *
 * @param move.next - The `extensions` section to store, from the one read
 *   now, or null to write nothing.
 * @param move.subsystem - What the config-write log names as the writer.
 * @param move.action - The audit action every moved pin records.
 * @param move.summary - The fixed audit summary.
 * @param move.audits - One entry per moved pin, from the section before.
 * @param move.failed - Logged when the config write fails.
 * @returns The `extensions` section after the write, or null when `next`
 *   wrote nothing or the write failed (logged; nothing is audited then).
 */
export function writePinMoves(move: {
  next: (before: ExtensionsConfig) => ExtensionsConfig | null;
  subsystem: string;
  action: string;
  summary: string;
  audits: (before: ExtensionsConfig) => PinMoveAudit[];
  failed: string;
}): ExtensionsConfig | null {
  const before = configManager.get('extensions');
  const next = move.next(before);
  if (!next) return null;
  try {
    configManager.set('extensions', next);
  } catch (err) {
    logger.warn(move.failed, err);
    return null;
  }
  const after = configManager.get('extensions');
  logConfigWrite(move.subsystem, 'extensions', before, after);
  const system = auditTrail()?.accounts.system();
  for (const { id, change } of move.audits(before)) {
    recordAudit({
      ...(system ? { actor: system } : {}),
      source: { surface: 'system' },
      action: move.action,
      operation: 'modify',
      outcome: 'ok',
      target: { type: 'extension', id, name: id },
      change,
      summary: move.summary,
    });
  }
  return after;
}
