/**
 * The permission surfaces (spec `agent-permissions`): the preset picker, the
 * list of areas with their three-way switches and individual actions, which
 * renders both the default layer and one agent's layer (with its exceptions chip
 * and apply-to-overrides dialog), the Files & commands rows, the history with
 * its Undo, the "why?" behind every state, and the read-only list of what one
 * agent can do; and the agents the owner made (spec `fewer-asks`).
 *
 * @module features/permissions
 */
export { PermissionList, type PermissionListProps } from './ui/PermissionList';
export { PermissionHistory, type PermissionHistoryProps } from './ui/PermissionHistory';
export { NewAgentRecordNotice } from './ui/NewAgentRecordNotice';
export { PresetPicker, type PresetPickerProps } from './ui/PresetPicker';
export {
  DefaultFilesAndCommandsRow,
  type DefaultFilesAndCommandsRowProps,
} from './ui/FilesAndCommandsRow';
export { PermissionWhy } from './ui/PermissionWhy';
export { OwnerMadeRow, type OwnerMadeRowProps } from './ui/OwnerMadeRow';
export { OwnerMadeList, OWNER_MADE_FILTER_AT } from './ui/OwnerMadeList';
export { OwnerMadePromptDialog, type OwnerMadePromptDialogProps } from './ui/OwnerMadePromptDialog';
export { AgentCanDo } from './ui/AgentCanDo';
export {
  BLOCKED_IS_NOT_A_SANDBOX,
  PRESET_LABEL,
  RULES_DONT_HIDE_FOLDER_FILES,
  STATE_LABEL,
} from './lib/permission-copy';
export { filesWhy, stateWhy } from './lib/permission-why';
export {
  OWNER_MADE_PROMPT_BODY,
  OWNER_MADE_PROMPT_OPEN,
  OWNER_MADE_PROMPT_TITLE,
  OWNER_MADE_SECTION_DESCRIPTION,
  OWNER_MADE_SECTION_TITLE,
} from './lib/owner-made-copy';
