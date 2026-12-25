/**
 * Every Agent browser control a caller may reach, for the authority test: its REST call, its
 * capability and `/invoke` input when the mount serves it, and the browser work it does.
 *
 * @module routes/__tests__/local-browser-endpoints
 */

/** A made-up profile's id. */
export const PROFILE = '11111111-1111-4111-8111-111111111111';

const URL_BODY = { url: 'https://example.test/' };
const HANDOFF = { handoffId: 'h1' };

/** `[method, path, body, the browser work it does, capability, input fields the path carries]`. */
export const LOCAL_BROWSER_ENDPOINTS = [
  [
    'post',
    '/profiles/default/forget-sign-ins',
    undefined,
    'forgetProfile',
    'forget_sign_ins',
    { id: 'default' },
  ],
  [
    'post',
    `/profiles/${PROFILE}/forget-sign-ins`,
    undefined,
    'forgetProfile',
    'forget_sign_ins',
    { id: PROFILE },
  ],
  ['delete', `/profiles/${PROFILE}`, undefined, 'deleteProfile', 'delete_profile', { id: PROFILE }],
  // Always refused, so it does no work.
  ['post', '/profiles', undefined, undefined, 'create_profile', {}],
  // Still a hand route, so it has no capability.
  ['get', '/state', undefined, 'state', undefined, {}],
  ['get', '/handoff/state', undefined, 'state', 'get_handoff_state', {}],
  ['post', '/windows', { mode: 'new-window' }, 'open', 'open_window', {}],
  ['post', '/tabs/tab-1/select', undefined, 'selectTab', 'select_tab', { id: 'tab-1' }],
  ['post', '/navigate', URL_BODY, 'navigate', 'navigate', {}],
  ['post', '/take-over', undefined, 'takeOver', 'take_over', {}],
  ['post', '/history', { direction: 'back' }, 'stepHistory', 'step_history', {}],
  ['post', '/pause', undefined, 'pause', 'pause', {}],
  ['post', '/resume', undefined, 'resume', 'resume', {}],
  ['post', '/disconnect', undefined, 'disconnect', 'disconnect', {}],
  ['post', '/sign-in-window', URL_BODY, 'signIn', 'open_sign_in_window', {}],
  ['delete', '/sign-in-window', HANDOFF, 'finishSignIn', 'finish_sign_in', {}],
  ['post', '/handoff/hand-back', HANDOFF, 'handBack', 'hand_back', {}],
  ['delete', '/handoff', HANDOFF, 'stop', 'stop_handoff', {}],
] as const;
