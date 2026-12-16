/**
 * The Activity lines for repo settings a launch paused, and for when they run
 * again (DOR-3298). Names only: a file name or a settings key, never what it
 * says.
 *
 * Each line is an `activity` record on the turn port's facts sink, by the
 * Claude Code runtime and DorkOS, with no run or chat of its own (step C13-4).
 * The space side writes the row, so this computer code imports no Activity
 * writer.
 *
 * Each worktree and kind says "paused" once per content, and "running again"
 * once after that, so a chat that runs twenty turns in a paused worktree
 * leaves one line, not twenty. Remembered in memory only: a restart may say
 * "paused" once more.
 *
 * @module services/runtimes/claude-code/repo-settings/repo-config-activity
 */
import { logger } from '../../../../lib/logger.js';
import { recordProducer } from '../../../core/record-producer/record-producer.js';
import type { RepoConfigKind } from './repo-config-consent.js';

/** One line for the feed. */
interface RepoConfigActivityEntry {
  /** Which setting. */
  kind: RepoConfigKind;
  /** Whether it paused or runs again. */
  state: 'paused' | 'running';
  /** The worktree's folder. */
  cwd: string;
  /** The sentence. */
  summary: string;
}

const report = recordProducer('repo-config-activity', ['activity']);

/**
 * Report one line. Recording is never worth a launch: a report that throws is
 * logged, never raised.
 */
function reportLine(entry: RepoConfigActivityEntry): void {
  try {
    report({
      kind: 'activity',
      actor: { kind: 'runtime', runtime: 'claude-code' },
      at: Date.now(),
      by: 'dorkos',
      category: 'system',
      eventType: entry.state === 'paused' ? 'repo_config.paused' : 'repo_config.running',
      resourceType: 'folder',
      resourceId: entry.cwd,
      summary: entry.summary,
      metadata: { kind: entry.kind },
    });
  } catch (error) {
    logger.warn('[RepoConfig] a repo settings line could not be recorded', {
      producer: 'repo-config-activity',
      kind: 'activity',
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** What each kind is called in a line. */
const NOUN: Record<RepoConfigKind, string> = {
  hooks: 'repo hooks',
  local: 'local settings',
  mcpJson: 'repo MCP servers',
};

/** The last paused content per worktree and kind. */
const pausedNow = new Map<string, string>();

/** Forget every remembered state (tests). */
export function forgetRepoConfigActivity(): void {
  pausedNow.clear();
}

/**
 * Say a setting is paused in a worktree, once per content.
 *
 * @param kind - Which setting.
 * @param cwd - The worktree's folder.
 * @param worktree - Its name, for the line.
 * @param what - What changed, by name (`.claude/settings.json changed`).
 * @param digest - The paused content, so the same pause is said once.
 */
export function notePaused(
  kind: RepoConfigKind,
  cwd: string,
  worktree: string,
  what: string,
  digest: string
): void {
  const key = `${kind}\u0000${cwd}`;
  if (pausedNow.get(key) === digest) return;
  pausedNow.set(key, digest);
  reportLine({
    kind,
    state: 'paused',
    cwd,
    summary: `Paused ${NOUN[kind]} in ${worktree}: ${what}.`,
  });
}

/**
 * Say a setting runs again in a worktree, only if it was said to be paused.
 *
 * @param kind - Which setting.
 * @param cwd - The worktree's folder.
 * @param worktree - Its name, for the line.
 */
export function noteRunning(kind: RepoConfigKind, cwd: string, worktree: string): void {
  const key = `${kind}\u0000${cwd}`;
  if (!pausedNow.delete(key)) return;
  const noun = NOUN[kind];
  reportLine({
    kind,
    state: 'running',
    cwd,
    summary: `${noun[0].toUpperCase()}${noun.slice(1)} running again in ${worktree}.`,
  });
}
