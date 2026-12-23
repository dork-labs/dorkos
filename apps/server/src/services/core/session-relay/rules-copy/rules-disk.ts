/**
 * Where an agent computer keeps its rules copies on disk (spec
 * `space-computer-contract` §5.6 and §14, step W10): one file per run in
 * `<data>/agent-computer/rules/`, owned by the computer's user, so a turn
 * keeps its rules across a short drop.
 *
 * **Write-only.** Nothing here reads a copy back: what decides a call is the
 * copy held in memory, and after a restart every file is deleted unread
 * ({@link RulesDisk.clearAtBoot}). No agent's file tools may read or write the
 * folder, at any level (`protected-paths.ts`, proof G2).
 *
 * @module services/core/session-relay/rules-copy/rules-disk
 */
import { rmSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@dorkos/shared/atomic-write';
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import type { SignedRulesCopy } from '@dorkos/shared/wire/rules';
import { logger } from '../../../../lib/logger.js';

/** The folder under the data folder that holds the copies. */
export const RULES_COPIES_DIR = path.join('agent-computer', 'rules');

/** One file per run, written and deleted in order. Never read. */
export class RulesDisk {
  private readonly queues = new Map<string, Promise<void>>();

  /**
   * Hold the data folder.
   *
   * @param dorkHome - Read per call; the live data folder in production.
   * @param writeCopy - Write one file whole; injectable for tests.
   */
  constructor(
    private readonly dorkHome: () => string,
    private readonly writeCopy: (file: string, text: string) => Promise<void> = (file, text) =>
      writeFileAtomic(file, text, { mode: 0o600 })
  ) {}

  /** The folder. */
  get folder(): string {
    return path.join(this.dorkHome(), RULES_COPIES_DIR);
  }

  /**
   * Delete every copy on disk without reading one. Once, at boot, before any
   * copy is taken.
   */
  clearAtBoot(): void {
    rmSync(this.folder, { recursive: true, force: true });
  }

  /**
   * Keep a run's copy, replacing the one before. A failure is logged: the
   * copy in memory still holds.
   *
   * @param signed - The copy as it came.
   */
  write(signed: SignedRulesCopy): Promise<void> {
    return this.queue(signed.runId, async () => {
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      const text = JSON.stringify({ copy: signed.copy, signature: signed.signature });
      await this.writeCopy(this.fileOf(signed.runId), text);
    });
  }

  /**
   * Delete a run's copy, after any write before it.
   *
   * @param runId - The run.
   */
  remove(runId: string): Promise<void> {
    return this.queue(runId, () => rm(this.fileOf(runId), { force: true }));
  }

  /** A run's file. The id is a ULID, checked before any path is joined. */
  private fileOf(runId: string): string {
    if (!AGENT_ID_PATTERN.test(runId)) throw new Error('Not a run id');
    return path.join(this.folder, `${runId}.json`);
  }

  private queue(runId: string, work: () => Promise<void>): Promise<void> {
    const next = (this.queues.get(runId) ?? Promise.resolve()).then(work).catch((error) => {
      logger.warn('[SessionRelay] A rules copy on disk could not be kept', {
        error: (error as Error).name,
      });
    });
    this.queues.set(runId, next);
    void next.then(() => {
      if (this.queues.get(runId) === next) this.queues.delete(runId);
    });
    return next;
  }
}
