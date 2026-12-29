/**
 * Which capabilities answer only on their own REST path (`routes/own-path-only.ts`, DOR-4978), and
 * that by id each one answers exactly as an id nobody has, before anything about it runs.
 *
 * @vitest-environment node
 */
import { expect, it } from 'vitest';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { answersOnOwnPathOnly } from '../own-path-only.js';

const registry = composeCapabilityRegistryForDocs();
const covered = registry.capabilities.filter(answersOnOwnPathOnly);

/** Every covered id. Adding one here is a reviewed edit: a route joins or leaves `/invoke`. */
const OWN_PATH_ONLY = [
  'connectors.execute_linear_query',
  'connectors.shell_execute_read',
  'connectors.shell_execute_write',
  'connectors.shell_list_granted_operations',
  'extensions.allow_forward',
  'extensions.create_media_ticket',
  'extensions.drop_forward',
  'extensions.forward',
  'extensions.get_forward_agents',
  'extensions.get_room_thread',
  'extensions.get_room_unread',
  'extensions.list_forward_replies',
  'extensions.list_forward_stamps',
  'extensions.list_rooms',
  'extensions.mark_room_read',
  'extensions.remove_secret',
  'extensions.reply_in_room',
  'extensions.reset_setting',
  'extensions.save_data',
  'extensions.save_prefs',
  'extensions.set_forward_agents',
  'extensions.set_secret',
  'extensions.set_setting',
  'extensions.start_work',
  'sessions.read_location',
];

it('covers exactly the pinned ids', () => {
  expect(covered.map(({ id }) => id).sort()).toEqual(OWN_PATH_ONLY);
});

it('gives a mini app’s own calls a path and no other way in', () => {
  const own = covered.filter(({ surfaces }) => surfaces.http?.callerBar === 'mini-app');
  expect(own).toHaveLength(19);
  for (const { id, surfaces } of own) {
    expect(surfaces.http?.path, id).toBeDefined();
    expect(surfaces.mcp, id).toBeUndefined();
  }
});

it.each(OWN_PATH_ONLY)('answers %s by id as an id nobody has', async (id) => {
  const routes = createCapabilitiesInvokeRoutes(registry);
  const ask = async (name: string) => {
    const res = await routes.request(`/${name}/invoke`, { method: 'POST', body: '{}' });
    return [res.status, (await res.text()).replaceAll(name, '<id>')];
  };
  const answer = await ask(id);
  expect(answer).toEqual(await ask('extensions.no_such_thing'));
  expect(answer[0]).toBe(404);
});
