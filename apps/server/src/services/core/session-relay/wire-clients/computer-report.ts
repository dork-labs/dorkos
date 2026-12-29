/**
 * What this computer reports to its home in `computer.status` (spec
 * `space-computer-contract` §4.4 and §5.9, step W7, DOR-5288): its boot, the
 * boot's key, the runtimes it runs, and the version of each agent's facts it
 * holds (W11).
 *
 * The boot key decides, with the boot id, whether a dial of this computer may
 * take over from its live connection as a reconnect. It is made here, once per
 * report source (one per process), from 32 random bytes, and held only in this
 * process's memory: never written to disk, a log line or a view.
 *
 * The facts that live elsewhere (the run record's boot epoch, the runtimes
 * registered, the agents' copies) are handed in by startup, so this module
 * reads no other domain.
 *
 * @module services/core/session-relay/wire-clients/computer-report
 */
import { randomBytes } from 'node:crypto';
import { ulid } from 'ulidx';
import { COMPUTER_STATUS_MAX_RUNTIMES, type ComputerStatusRuns } from '@dorkos/shared/wire/status';
import { EMPTY_REPORT, type ComputerReportSource } from './status-reporter.js';

/** A runtime type as a status may name it. */
const RUNTIME_TYPE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The facts a report reads from elsewhere on this computer. */
export interface ComputerReportFacts {
  /** This process's boot: the run record's epoch, or `undefined` before it is installed. */
  bootId(): string | undefined;
  /** The types of the runtimes registered now. */
  runtimeTypes(): readonly string[];
  /** The run of refusals from the home's address not yet reported (W6). */
  refusals?: ComputerReportSource['refusals'];
  /** The version of each agent's facts this computer holds (W11); none, an empty list. */
  facts?: () => Pick<ComputerStatusRuns, 'facts' | 'factsMore'>;
  /** The runs its outbox still owes facts for, and whether it is full (W14); none, empty. */
  outbox?: () => Pick<ComputerStatusRuns, 'owed' | 'owedMore' | 'outboxFull'>;
  /** The runs, chats and asks its turn taker holds, and their changes (W20 S2); none, empty. */
  turns?: {
    status(): Pick<ComputerStatusRuns, 'held' | 'chats' | 'asks'>;
    onChange: NonNullable<ComputerReportSource['onChange']>;
  };
}

/**
 * This process's report source. The boot is fixed when it is made (a new
 * ULID if the run record is not installed yet), and so is its key. A list
 * whose source is not handed in stays empty.
 *
 * @param facts - What it reads from elsewhere on this computer.
 */
export function computerReport(facts: ComputerReportFacts): ComputerReportSource {
  const bootId = facts.bootId() ?? ulid();
  // Held only here, in this process's memory.
  const bootKey = randomBytes(32).toString('base64url');
  return {
    ...(facts.refusals ? { refusals: facts.refusals } : {}),
    ...(facts.turns ? { onChange: (listener) => facts.turns!.onChange(listener) } : {}),
    bootId: () => bootId,
    bootKey: () => bootKey,
    runs: () => ({
      ...EMPTY_REPORT,
      ...facts.facts?.(),
      ...facts.outbox?.(),
      ...facts.turns?.status(),
      runtimes: facts
        .runtimeTypes()
        .filter((type) => RUNTIME_TYPE.test(type))
        .slice(0, COMPUTER_STATUS_MAX_RUNTIMES)
        .map((type) => ({ type })),
    }),
  };
}
