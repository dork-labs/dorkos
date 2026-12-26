/**
 * The permission surfaces (spec `agent-permissions`): the preset picker, the
 * list of areas with their three-way switches and individual actions, which
 * renders both the default layer and one agent's layer (with its exceptions chip
 * and apply-to-overrides dialog), the Files & commands rows, the history with
 * its Undo, the "why?" behind every state, and the read-only list of what one
 * agent can do; and the agents the owner made and the trusted sources (spec `fewer-asks`).
 *
 * @module features/permissions
 */
export { PermissionList, type PermissionListProps } from './ui/PermissionList';
export { PermissionHistory, type PermissionHistoryProps } from './ui/PermissionHistory';
export type { RowDisclosure } from './model/use-open-rows';
export { NewAgentRecordNotice } from './ui/NewAgentRecordNotice';
export { PresetPicker, type PresetPickerProps } from './ui/PresetPicker';
export {
  DefaultFilesAndCommandsRow,
  type DefaultFilesAndCommandsRowProps,
} from './ui/FilesAndCommandsRow';
export { DefaultOutsideTextRow } from './ui/OutsideTextRow';
export { PermissionWhy } from './ui/PermissionWhy';
export { OwnerMadeRow } from './ui/OwnerMadeRow';
export { OwnerMadeList } from './ui/OwnerMadeList';
export { TrustedSourcesSection } from './ui/TrustedSourcesSection';
export { OwnerMadePromptDialog, type OwnerMadePromptMode } from './ui/OwnerMadePromptDialog';
export { OwnerMadeFolderLine } from './ui/OwnerMadeLabels';
export { useAnswerMovedNotice } from './model/use-answer-moved-notice';
export { AgentCanDo } from './ui/AgentCanDo';
export {
  BLOCKED_IS_NOT_A_SANDBOX,
  PRESET_LABEL,
  RULES_DONT_HIDE_FOLDER_FILES,
  STATE_LABEL,
} from './lib/permission-copy';
export { filesWhy, stateWhy } from './lib/permission-why';
export {
  OWNER_MADE_MOVED_CHOOSE,
  OWNER_MADE_MOVED_LEAVE,
  OWNER_MADE_MOVED_LEAVE_ALL,
  OWNER_MADE_MOVED_MARK,
  OWNER_MADE_PROMPT_BODY,
  OWNER_MADE_PROMPT_OPEN,
  OWNER_MADE_PROMPT_TITLE,
  OWNER_MADE_SECTION_DESCRIPTION,
  OWNER_MADE_SECTION_TITLE,
  ownerMadeMovedBody,
  ownerMadeMovedNames,
  ownerMadeMovedTitle,
} from './lib/owner-made-copy';
