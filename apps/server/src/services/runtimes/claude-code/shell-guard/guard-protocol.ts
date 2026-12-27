/**
 * What the server and the shell guard's child process say to each other (DOR-3300).
 *
 * @module services/runtimes/claude-code/shell-guard/guard-protocol
 */
import type { HeldFolders } from '../folder-settings/dev-link-deny.js';
import type { ShellCheckAnswer } from './shell-check.js';
import { isShellWriteVerdict } from './verdict.js';
import { ENV_PARTS, type UnclearWhy } from './word-exactness.js';

/** The reasons a child may give for `unclear`. */
const UNCLEAR_WHYS: readonly UnclearWhy[] = [
  'unknown-name',
  'set-at-run-time',
  'unmodelled-form',
  'substitution',
  'unclear-folder',
];

/** What a child may say a refused write is about. */
const ANSWER_ABOUTS: readonly NonNullable<ShellCheckAnswer['about']>[] = [
  'database',
  'dev-link',
  'own-mini-apps',
  'other-mini-apps',
];

/** The folders a check is measured from, as plain data: what crosses to the child. */
export interface WireRoots {
  cwd: string;
  start?: string | null;
  shell?: 'bash' | 'zsh' | 'sh' | 'unknown';
  unclearRefuses?: boolean;
  dorkHome: string;
  home: string;
  accounts: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  agentHomes: readonly string[];
  openHome?: string;
  full?: boolean;
  protectedWrites?: boolean;
  heldFolders?: HeldFolders;
}

/** The server asks the child about one command. */
export interface GuardRequest {
  id: number;
  command: string;
  roots: WireRoots;
  reads: boolean;
}

/** The child's first message: it started, it holds no power to change anything, and it can answer. */
export interface GuardReady {
  type: 'ready';
}

/** The child's answer about one command. */
export interface GuardAnswer {
  type: 'answer';
  id: number;
  answer: ShellCheckAnswer;
}

/** Whether a message from the child is its ready message. */
export function isGuardReady(message: unknown): message is GuardReady {
  return (message as GuardReady | null)?.type === 'ready';
}

/** The answer in a child's message, or `null` when it isn't one: anything else counts as a failure. */
export function answerFrom(message: unknown, id: number): ShellCheckAnswer | null {
  const candidate = message as Partial<GuardAnswer> | null;
  if (candidate?.type !== 'answer' || candidate.id !== id) return null;
  const answer = candidate.answer;
  if (typeof answer?.reaches !== 'boolean') return null;
  if (!isShellWriteVerdict(answer.write)) return null;
  // Only the fields this side reads, each a known value: anything else from the child is dropped.
  const why = UNCLEAR_WHYS.includes(answer.why as never) ? answer.why : undefined;
  return {
    write: answer.write,
    reaches: answer.reaches,
    ...(why ? { why } : {}),
    ...(ENV_PARTS.includes(answer.part as never) ? { part: answer.part } : {}),
    ...(ANSWER_ABOUTS.includes(answer.about as never) ? { about: answer.about } : {}),
  };
}
