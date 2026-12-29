/**
 * The surfaces of a space that declare a network mode: one run of `network-mode-surfaces.ts`,
 * sorted by id, kept here so that list stays under its line budget.
 *
 * @module services/core/capabilities/__tests__/registry/network-mode-space-surfaces
 */

/** The pinned surfaces of a space, sorted by capability id. */
export const SPACE_NETWORK_MODE_SURFACES: readonly (readonly (string | undefined)[])[] = [
  // The owner's side of a space (DOR-4978): the owner on another device, as the hand routes let them.
  [
    'spaces.accept_rules',
    'handler-rules',
    'put',
    '/api/communities/{ref}/rules/acceptance',
    'person',
  ],
  [
    'spaces.add_agent',
    'handler-rules',
    'post',
    '/api/communities/{ref}/agents/{localAgentId}/enroll',
    'person',
  ],
  [
    'spaces.add_agent_to_room',
    'handler-rules',
    'post',
    '/api/communities/{ref}/rooms/{roomId}/agents/{localAgentId}/membership',
    'person',
  ],
  [
    'spaces.remove_agent',
    'handler-rules',
    'delete',
    '/api/communities/{ref}/agents/{localAgentId}',
    'person',
  ],
  [
    'spaces.remove_agent_from_room',
    'handler-rules',
    'delete',
    '/api/communities/{ref}/rooms/{roomId}/agents/{localAgentId}/membership',
    'person',
  ],
  [
    'spaces.report_message',
    'handler-rules',
    'post',
    '/api/communities/{ref}/rooms/{roomId}/entries/{entryId}/reports',
    'person',
  ],
  [
    'spaces.set_agent_direct_messages',
    'handler-rules',
    'put',
    '/api/communities/{ref}/agents/{localAgentId}/dms',
    'person',
  ],
  [
    'spaces.set_display_name',
    'handler-rules',
    'put',
    '/api/communities/{ref}/me/display-name',
    'person',
  ],
  ['spaces.start_direct_message', 'handler-rules', 'post', '/api/communities/{ref}/dms', 'person'],
];
