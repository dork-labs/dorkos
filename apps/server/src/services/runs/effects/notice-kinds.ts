/**
 * The inbox kinds the run record's outbox tells a person through (spec
 * `turns-survive-restarts` §6.2, §7.4), in one place for the notification
 * registry to declare: a mini app's start that never ran, a turn a restart
 * touched, and a watcher's wake that never reached its chat.
 *
 * @module services/runs/effects/notice-kinds
 */
export { WORK_NOT_STARTED_ENTRIES, type WorkNotStartedPayloads } from './work-not-started.js';
export { RESTART_NOTICE_ENTRIES, type RestartNoticePayloads } from './restart-notices.js';
export { WAKE_NOT_DELIVERED_ENTRIES, type WakeNotDeliveredPayloads } from './wake-not-delivered.js';
