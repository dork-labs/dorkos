/**
 * The turn port's facts and records, on an agent computer whose home is
 * another computer (spec `space-computer-contract` §7.1 and §7.2, step W14):
 * each goes into the outbox, which sends it to the home.
 *
 * - A fact or a record is checked against the same schema the home reads it
 *   with, and held to one call's size, before it is written. One that fails can
 *   never be sent, so it is logged and refused with {@link UnsendableError}:
 *   trying it again is no use, and an entry the home cannot read never enters
 *   the outbox.
 * - A `bound` fact is this computer's own loopback binding; its tool calls
 *   name their run instead, so it is never sent.
 * - **A required re-key throws.** It needs the home's occupancy check inside
 *   the same transaction as the computer's own (C13 §3.3), which no wire can
 *   give. Its producer's catch turns the throw into a refused re-key, so it
 *   fails closed. A plain re-key is sent like any record.
 *
 * Startup composes these in place of the in-process sink only where this
 * computer's home is another computer (the computer entry, step W20); a Mac's
 * own sink is unchanged.
 *
 * @module services/core/session-relay/wire-clients/outbox/outbox-sink
 */
import {
  ComputerRecordSchema,
  type ComputerRecord,
  type ComputerRecordKind,
} from '@dorkos/shared/computer-records';
import type { RunFact } from '@dorkos/shared/turn-port';
import { WIRE_REPORT_MAX_BYTES } from '@dorkos/shared/wire/records';
import { WireRunFactSchema } from '@dorkos/shared/wire/turns';
import { logger } from '../../../../../lib/logger.js';
import type { ComputerOutbox } from './outbox-store.js';

/** A required re-key reported where its home is another computer. */
export class RequiredRekeyOverWireError extends Error {
  constructor() {
    super(
      'A required re-key needs its home’s checks in the same step, so it cannot go to another computer.'
    );
    this.name = 'RequiredRekeyOverWireError';
  }
}

/** A fact or a record its home could never read: trying it again is no use. */
export class UnsendableError extends Error {
  constructor(what: string, why: string) {
    super(`${what} can never be sent to the home: ${why}`);
    this.name = 'UnsendableError';
  }
}

/** The turn port's facts and records, into the outbox. */
export interface OutboxReports {
  /**
   * Put one run fact in the outbox.
   *
   * @param fact - What happened.
   * @throws When the entry cannot be written, and {@link UnsendableError} when it can never be sent.
   */
  report(fact: RunFact): void;
  /**
   * Put one record in the outbox.
   *
   * @param record - What the computer reports.
   * @throws When the entry cannot be written, {@link UnsendableError} when it can never be sent,
   *   and {@link RequiredRekeyOverWireError} for a required re-key.
   */
  record(record: ComputerRecord): void;
  /**
   * Whether a kind goes to the home: every kind does.
   *
   * @param kind - A record kind.
   */
  takes(kind: ComputerRecordKind): boolean;
}

/** Why a report is too large for one call, or `undefined` when it fits (`wire/records.ts`). */
function tooLarge(body: unknown): string | undefined {
  return Buffer.byteLength(JSON.stringify(body), 'utf8') > WIRE_REPORT_MAX_BYTES
    ? 'it is too large to send'
    : undefined;
}

/**
 * The turn port's facts and records, into this outbox.
 *
 * @param outbox - The computer's outbox.
 */
export function outboxReports(outbox: ComputerOutbox): OutboxReports {
  return {
    report(fact) {
      if (fact.kind === 'bound') return;
      const parsed = WireRunFactSchema.safeParse(fact);
      const why = !parsed.success ? 'it does not parse' : tooLarge(parsed.data);
      if (!parsed.success || why) {
        // A run whose fact cannot go is one the home may never hear end: said loudly.
        logger.error('[SessionRelay] a run fact could not be sent to the home', {
          kind: fact.kind,
          runId: 'runId' in fact ? fact.runId : undefined,
          why,
        });
        throw new UnsendableError(`A ${fact.kind} fact`, why ?? 'it does not parse');
      }
      outbox.append('fact', parsed.data.runId, parsed.data);
    },
    record(record) {
      if (record.kind === 'chat_rekeyed' && record.required === true) {
        throw new RequiredRekeyOverWireError();
      }
      const parsed = ComputerRecordSchema.safeParse(record);
      const why = !parsed.success ? 'it does not parse' : tooLarge(parsed.data);
      if (!parsed.success || why) {
        logger.warn('[SessionRelay] a record was not sent', {
          kind: typeof record?.kind === 'string' ? record.kind.slice(0, 64) : undefined,
          why,
        });
        throw new UnsendableError('A record', why ?? 'it does not parse');
      }
      outbox.append('record', parsed.data.runId ?? null, parsed.data);
    },
    takes: () => true,
  };
}
