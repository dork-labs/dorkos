import type { ConnectionState } from '@dorkos/shared/types';
import type { ToolCallState } from '../../model/chat-types';
import type { InteractiveToolHandle } from '../message';

/** Going through waiting tool requests together or one at a time. */
export interface OneByOne {
  /** The group card shows, in place of any single one. */
  grouped: boolean;
  /** Show the first request on its own. */
  start: () => void;
  /** Stay on this request if another arrives: the person is already using its card. */
  keep: () => void;
  /** Go back to the group card. */
  seeAll: () => void;
}

/** Interactive tool state shared between the message list and input zone. */
export interface InteractionProps {
  active: ToolCallState | null;
  pendingApprovals: ToolCallState[];
  oneByOne: OneByOne;
  focusedOptionIndex: number;
  /** Whether the page-wide keys answer the active card now. */
  keysReady?: boolean;
  onToolRef: (handle: InteractiveToolHandle | null) => void;
  onToolDecided: (toolCallId: string, answers?: Record<string, string>) => void;
}

/** Live-sync connection state for the status-bar connection indicator. */
export interface SyncPresenceProps {
  connectionState: ConnectionState;
}
