/**
 * The rooms' part of `network-mode-surfaces.ts`, in the same shape and order. Its own file so that
 * list stays under its line budget; a change here is a reviewed change to who may act from the network.
 *
 * @module services/core/capabilities/__tests__/registry/network-mode-room-surfaces
 */

/** The pinned `rooms.*` surfaces, sorted by capability id. */
export const NETWORK_MODE_ROOM_SURFACES: readonly (readonly (string | undefined)[])[] = [
  [
    'rooms.change_canvas_document',
    'handler-rules',
    'patch',
    '/api/rooms/{id}/canvas/{documentId}',
    undefined,
  ],
  ['rooms.change_settings', 'handler-rules', 'patch', '/api/rooms/{id}', undefined],
  [
    'rooms.close_canvas_document',
    'handler-rules',
    'delete',
    '/api/rooms/{id}/canvas/{documentId}',
    undefined,
  ],
  [
    'rooms.discuss_canvas_document',
    'handler-rules',
    'post',
    '/api/rooms/{id}/canvas/{documentId}/thread',
    undefined,
  ],
  ['rooms.follow', 'handler-rules', 'put', '/api/rooms/{id}/follow', undefined],
  ['rooms.halt', 'handler-rules', 'post', '/api/rooms/{id}/halt', undefined],
  ['rooms.halt_agent', 'handler-rules', 'post', '/api/rooms/{id}/halt/{authorId}', undefined],
  [
    'rooms.mark_canvas_editing',
    'handler-rules',
    'post',
    '/api/rooms/{id}/canvas/{documentId}/editing',
    undefined,
  ],
  [
    'rooms.mark_canvas_viewing',
    'handler-rules',
    'post',
    '/api/rooms/{id}/canvas/viewing',
    undefined,
  ],
  [
    'rooms.move_seat',
    'handler-rules',
    'post',
    '/api/rooms/{id}/members/{authorId}/reseat',
    undefined,
  ],
  ['rooms.open', 'handler-rules', 'post', '/api/rooms', undefined],
  ['rooms.open_canvas_document', 'handler-rules', 'post', '/api/rooms/{id}/canvas', undefined],
  ['rooms.post_message', 'handler-rules', 'post', '/api/rooms/{id}/entries', undefined],
  [
    'rooms.promote_hold',
    'handler-rules',
    'post',
    '/api/rooms/{id}/holds/{authorId}/promote',
    undefined,
  ],
  [
    'rooms.remove_member',
    'handler-rules',
    'delete',
    '/api/rooms/{id}/members/{authorId}',
    undefined,
  ],
  [
    'rooms.rename_author',
    'handler-rules',
    'patch',
    '/api/rooms/authors/{authorId}/handle',
    undefined,
  ],
  ['rooms.reply_in_thread', 'handler-rules', 'post', '/api/rooms/{id}/threads', undefined],
  ['rooms.seat_member', 'handler-rules', 'post', '/api/rooms/{id}/members', undefined],
  [
    'rooms.set_member_response',
    'handler-rules',
    'patch',
    '/api/rooms/{id}/members/{authorId}',
    undefined,
  ],
  ['rooms.share_view', 'handler-rules', 'post', '/api/rooms/{id}/follow/view', undefined],
  [
    'rooms.toggle_reaction',
    'handler-rules',
    'post',
    '/api/rooms/{id}/entries/{entryId}/reactions',
    undefined,
  ],
  ['rooms.unfollow', 'handler-rules', 'delete', '/api/rooms/{id}/follow', undefined],
];
