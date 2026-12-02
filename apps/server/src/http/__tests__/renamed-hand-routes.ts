/**
 * The hand routes whose paths named an action and now name a thing (DOR-4978),
 * as concrete requests: each old path and the one that replaced it. The parity
 * tests read this one list: `contract/renamed-hand-routes.contract.test.ts` for
 * every caller at this computer, and `renamed-hand-routes-network.test.ts` for a
 * device on the network.
 */
export const RENAMED_HAND_ROUTES = [
  ['POST /api/admin/reset/prepare', 'POST /api/admin/reset-tokens'],
  ['POST /api/admin/reset', 'POST /api/admin/resets'],
  ['POST /api/cloud/seats/s1/release', 'DELETE /api/cloud/seats/s1/assignment'],
  ['GET /api/cloud/communities/sign-in', 'GET /api/cloud/communities/sign-in-hosts'],
  [
    'POST /api/extensions/notes/forward/pending/p1/decline',
    'DELETE /api/extensions/notes/forward/pending/p1',
  ],
  [
    'PUT /api/extensions/notes/rooms/r1/threads/e1/read',
    'PUT /api/extensions/notes/rooms/r1/threads/e1/read-cursor',
  ],
  ['POST /api/files/copy', 'POST /api/files/copies'],
  ['POST /api/relay/adapters/reload', 'POST /api/relay/adapters/reloads'],
  ['POST /api/relay/bindings/b1/test', 'POST /api/relay/bindings/b1/tests'],
  ['POST /api/remote-access/close', 'POST /api/remote-access/closures'],
  ['POST /api/sign-in-landings/l1/retry', 'POST /api/sign-in-landings/l1/retries'],
  ['GET /api/workspaces/resolve?path=/nowhere', 'GET /api/workspaces/lookup?path=/nowhere'],
] as const;
