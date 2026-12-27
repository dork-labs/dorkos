/**
 * The `session_start` tool's contract: the arguments it parses to and the
 * result it returns. The input it accepts is `lib/session-start/input.ts`,
 * which the capability lists; `session-tools.ts` holds the handler.
 *
 * @module services/conversations/chat-messages/spin-off/input
 */
import type { EffortLevel } from '@dorkos/shared/types';
import type { WaitReason } from '@dorkos/shared/turn-port';
import type { SessionStartPermission } from './session-start-permission.js';
import type { SessionAlreadyRunningResult } from '../../claims/work-claim-start.js';

/** Parsed `session_start` arguments. */
export interface SessionStartArgs {
  prompt: string;
  title?: string;
  cwd: string;
  account?: string;
  runtime?: string;
  model?: string;
  effort?: EffortLevel;
  permissionMode?: string;
  seedContext?: string;
  agentPath?: string;
  reason?: string;
  reportBack?: 'auto' | 'off';
  claim?: string;
  startAnyway?: boolean;
}

/** The result of a started session. */
interface SessionStartedResult {
  /** The session's canonical id. */
  sessionId: string;
  /** The chat's title, as the sidebar shows it once the rename lands. */
  title: string;
  /** A markdown link that opens the chat, to use instead of its id. */
  link: string;
  /** Its `dork:chat:` reference, for a `/r/` link, or null when the id cannot be one. */
  ref: string | null;
  /** The runtime it runs on. */
  runtime: string;
  /** The account it was started on, or `null` when the usual choice decides. */
  account: { id: string; label: string | null } | null;
  /** The permission level it runs at. */
  permission: SessionStartPermission;
  /**
   * `carried` when the starting chat had read words from outside the team: the new chat counts
   * as having read them too. Else `clean`.
   */
  mark: 'clean' | 'carried';
  /**
   * `started`, or `waiting` when every launch slot is taken and its first turn
   * waits for one (it starts by itself when one frees). A refusal is an error
   * result instead.
   */
  status: 'started' | 'waiting';
  /** With `waiting`: why, and its place among its chat's waiting turns. */
  waiting?: { reason: WaitReason | null; place: number };
}

/**
 * What a successful `session_start` answers: the chat it started, or, when one
 * of the caller's own chats already holds the work (DOR-3690), that chat with
 * `status: 'already-running'` and nothing new started.
 */
export type SessionStartResult = SessionStartedResult | SessionAlreadyRunningResult;
