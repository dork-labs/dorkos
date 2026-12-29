/**
 * The Agent browser's doors on the capability mount that pass by the hand group's own middleware
 * (`routes/local-browser.ts`), each named on purpose: a door joins this list only once it declares
 * the `local-browser` bar, which runs the same check first (DOR-4978).
 *
 * @module routes/local-browser-mount-doors
 */

/** The doors, as `METHOD /path`. */
export const LOCAL_BROWSER_MOUNT_DOORS: readonly string[] = [
  'GET /api/local-browser/capabilities',
  'GET /api/local-browser/profiles',
  'POST /api/local-browser/profiles/:id/agents',
  'DELETE /api/local-browser/profiles/:id/agents/:agentId',
  'DELETE /api/local-browser/handoff',
  'DELETE /api/local-browser/profiles/:id',
  'DELETE /api/local-browser/sign-in-window',
  'GET /api/local-browser/handoff/state',
  'POST /api/local-browser/disconnect',
  'POST /api/local-browser/handoff/hand-back',
  'POST /api/local-browser/history',
  'POST /api/local-browser/navigate',
  'POST /api/local-browser/pause',
  'POST /api/local-browser/profiles',
  'POST /api/local-browser/profiles/:id/forget-sign-ins',
  'POST /api/local-browser/resume',
  'POST /api/local-browser/sign-in-window',
  'POST /api/local-browser/tabs/:id/select',
  'POST /api/local-browser/take-over',
  'POST /api/local-browser/windows',
];
