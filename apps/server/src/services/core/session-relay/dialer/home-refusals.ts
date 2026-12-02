/**
 * The run of refusals an agent computer met at an address it took for its
 * home, kept until its home has heard of it (spec `space-computer-contract`
 * W6; Security's note on W4's audit row).
 *
 * An agent computer has no owner of its own, so the audit row it writes for
 * such a run has nobody to read it there. So it also counts each refused dial
 * (the home did not know it, or could not prove it was the home) here, in its
 * own data folder, and reports the count and the time of the first in its next
 * `computer.status` once it reaches its home (`computer.status.refusals`). The
 * home keeps that as one event on the computer's record, which the person who
 * linked it reads. A count and a time, nothing else; cleared once the home
 * took it.
 *
 * @module services/core/session-relay/dialer/home-refusals
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  COMPUTER_STATUS_MAX_REFUSALS,
  ComputerStatusRefusalsSchema,
  type ComputerStatusRefusals,
} from '@dorkos/shared/wire/status';
import { logger } from '../../../../lib/logger.js';

const FILE = 'home-refusals.json';
const FILE_MODE = 0o600;

/** A run of refusals, counted on disk so a restart does not lose it. */
export class HomeRefusalRun {
  /**
   * Count in this folder.
   *
   * @param folder - The relay's folder in the data folder (`session-relay`).
   * @param now - The clock; injectable for tests.
   */
  constructor(
    private readonly folder: () => string,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** Count one refused dial; the first sets the time. */
  note(): void {
    const current = this.pending();
    const next: ComputerStatusRefusals = {
      count: Math.min((current?.count ?? 0) + 1, COMPUTER_STATUS_MAX_REFUSALS),
      since: current?.since ?? this.now().toISOString(),
    };
    try {
      this.write(next);
    } catch (error) {
      logger.warn('[SessionRelay] Could not count a refusal from the home', {
        error: (error as Error).name,
      });
    }
  }

  /** The run not yet reported, or `null`. A file that does not read is none. */
  pending(): ComputerStatusRefusals | null {
    try {
      const text = fs.readFileSync(path.join(this.folder(), FILE), 'utf8');
      const parsed = ComputerStatusRefusalsSchema.safeParse(JSON.parse(text) as unknown);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /**
   * The home took a report of this run: forget it, unless more refusals came
   * since it was read, which stay for the next report.
   *
   * @param sent - The run as it was reported.
   */
  delivered(sent: ComputerStatusRefusals): void {
    const current = this.pending();
    if (!current) return;
    try {
      if (current.count <= sent.count) {
        fs.rmSync(path.join(this.folder(), FILE), { force: true });
      } else {
        this.write({ count: current.count - sent.count, since: this.now().toISOString() });
      }
    } catch (error) {
      logger.warn('[SessionRelay] Could not clear a reported refusal run', {
        error: (error as Error).name,
      });
    }
  }

  /** Write the run whole, owner-only, through a temporary file. */
  private write(run: ComputerStatusRefusals): void {
    const folder = this.folder();
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, FILE);
    const partial = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(partial, JSON.stringify(ComputerStatusRefusalsSchema.parse(run)), {
      mode: FILE_MODE,
    });
    fs.renameSync(partial, file);
  }
}
