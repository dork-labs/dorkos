/**
 * A key on every web path that writes: a capability served by `POST`, `PUT`,
 * `PATCH` or `DELETE` needs Full autonomy or a person, as a hand-written route
 * does (`key-level-gate.ts`), unless {@link LOOSER_ON_PURPOSE} names it and says
 * what it does instead. The paths are the mount's own, so a new one fails here
 * until its row in `KEY_WRITES` is `full` or `person`, or it gets a line.
 */
import { expect, it } from 'vitest';
import { composeCapabilityRegistryForDocs } from '../../../services/core/self-description/dorkos-registry.js';
import { keyWriteAnswer } from '../key-writes.js';

/** The web writes with another answer, under what each does. */
const LOOSER_ON_PURPOSE: Readonly<Record<string, readonly string[]>> = {
  'It runs by the key’s level.': [
    'agent.pause',
    'agent.resume',
    'config.set_default_agent',
    'config.update',
    // Cancelling only stops an action.
    'connectors.cancel_held_action',
    'diff.revert',
    'extensions.follow_folder',
    'extensions.init_server',
    'extensions.rescan',
    'files.copy',
    'marketplace.check_files',
    'marketplace.clear_cache',
    'marketplace.create_source_refresh',
    'marketplace.create_update_check',
    'marketplace.prune_cache',
    'marketplace.review_held_back',
    'mcp.add',
    'mcp.disable',
    'mcp.enable',
    'mcp.import',
    'mcp.remove',
    'mcp.set_client',
    'mcp.test',
    'mcp.update',
    'page.list_add',
    'page.new_password',
    'page.publish',
    'page.share_link',
    'page.share_password',
    'page.take_down',
    'page.unshare',
    'page.update',
    'profile.link_identity',
    'profile.remove_photo',
    'profile.unlink_identity',
    'profile.update',
    'read-cursors.advance',
    'relay.add_connection',
    'relay.add_mailbox',
    'relay.block_unclaimed_chat',
    'relay.create_binding',
    'relay.delete_binding',
    'relay.ignore_unclaimed_chat',
    'relay.leave_unclaimed_chat',
    'relay.reload_connections',
    'relay.remove_mailbox',
    'relay.save_connection',
    'relay.test_connection',
    'relay.turn_off_connection',
    'relay.turn_on_connection',
    'relay.update_binding',
    'remote-access.close',
    'runs.clear_turn_usage',
    'runtime-control.cancel',
    'runtime-control.prepare',
    'runtime-control.release',
    'shapes.fork',
    'sign-in-landings.retry',
    'templates.create',
    'templates.delete',
    'terminal.close',
    'tunnel.close_tunnel',
    'wakes.cancel',
  ],
  'It holds the key to a rule of its own.': [
    'agent.send',
    'notifications.mark_all_read',
    'notifications.mark_read',
    'push.remove_subscription',
    'push.save_subscription',
    'runs.halt',
    'sessions.send_message',
    'work-claims.create_program_claim',
    'work-claims.delete_program_claim',
  ],
  'It changes nothing.': [
    'marketplace.create_dev_link_preview',
    'page.preview',
    'relay.test_binding',
    'runtime-control.status',
    'sessions.read_app_resource',
    'workbench.check_frame_scripts',
    'workbench.check_port',
    'workspaces.read_ports',
  ],
  'It only notes what the caller saw go wrong.': ['errors.report', 'sessions.report_stream_health'],
  'Only an agent’s own shell may call it.': [
    'connectors.shell_execute_read',
    'connectors.shell_execute_write',
  ],
};

it('needs Full autonomy or a person for a write on the web, but for the ones listed', () => {
  const looser = composeCapabilityRegistryForDocs()
    .capabilities.filter(({ surfaces: { http } }) => http && http.method.toLowerCase() !== 'get')
    // A person's own capability refuses every key already.
    .filter(({ surfaces }) => surfaces.http!.audience !== 'person')
    .map(({ id }) => id)
    .filter((id) => !['full', 'person'].includes(keyWriteAnswer(id) ?? 'none'));
  expect(looser.sort()).toEqual(Object.values(LOOSER_ON_PURPOSE).flat().sort());
});
