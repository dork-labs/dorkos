/**
 * The chat capabilities the mount serves, in mount order: one run of
 * `../mounted-capability-ids.ts`, kept here so that list stays under its line budget.
 *
 * @module routes/__tests__/mounted-ids/chats
 */

/** Every `sessions.*` capability the mount serves in that run, in the order it mounts them. */
export const MOUNTED_CHAT_CAPABILITY_IDS: readonly string[] = [
  'sessions.interrupt',
  'sessions.stop_task',
  'sessions.queue',
  'sessions.send_message',
  'sessions.update_queued_message',
  'sessions.remove_queued_message',
  'sessions.send_queued_message',
  'sessions.run_command_intent',
  'sessions.send_widget_action',
  'sessions.answer_ask',
  'sessions.list_daily_counts',
  'sessions.list_pending_interactions',
  'sessions.report_stream_health',
  'sessions.get_chat_activity',
  'sessions.get_limit_history',
  'sessions.list',
  'sessions.get',
  'sessions.list_recent',
  'sessions.update',
  'sessions.mark_opened',
  'sessions.read_app_resource',
  'sessions.fork',
  'sessions.reload_plugins',
  'sessions.switch_now',
  'sessions.continue',
  'sessions.wait_for_reset',
  'sessions.hand_in_page_captures',
  'sessions.hand_in_browser_result',
  'sessions.list_canvas',
  'sessions.read_canvas_document',
  'sessions.open_canvas_document',
  'sessions.update_canvas_document',
  'sessions.close_canvas_document',
  'sessions.set_canvas_editing',
  'sessions.get_continue_options',
  'sessions.cancel_continue',
];
