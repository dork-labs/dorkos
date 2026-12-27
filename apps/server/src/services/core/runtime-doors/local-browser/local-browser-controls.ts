/**
 * The Agent browser's page and handoff controls on the capability mount (DOR-4978), with the
 * answers their hand routes in `routes/local-browser.ts` gave: opening a browser, choosing a tab,
 * opening an address, Back and Forward, taking the page, Pause and Resume, the sign-in window,
 * answering a handoff and disconnecting.
 *
 * Each sits behind the `local-browser` bar (`lib/http/local-browser-bar.ts`), and each but Pause
 * and the handoff read adds the person check in the hand routes' sentence. Pause skips it on
 * purpose (DOR-3207): a stop should be easy to press, so it only ever stops. A `sessionId` in the
 * query picks a chat's page; left out, the person's own browser. Every browser refusal answers a
 * fixed sentence from `local-browser-refusals.ts`, never the browser's own words.
 *
 * @module services/core/runtime-doors/local-browser/local-browser-controls
 */
import { z } from 'zod';
import {
  LocalBrowserHandoffAnswerSchema,
  LocalBrowserHistoryDirectionSchema,
  LocalBrowserOpenSchema,
  LocalBrowserPersonStateSchema,
  LocalBrowserProfileIdSchema,
  LocalBrowserStateSchema,
  type LocalBrowserPersonState,
  type LocalBrowserSignInRequest,
} from '@dorkos/shared/local-browser';
import type { LocalBrowserPersonOnly } from '@dorkos/shared/capabilities';

import {
  defineCapability,
  type CapabilityDefinition,
  type CapabilityDeps,
} from '../../capabilities/capability-definition.js';
import { AREA_NOTE, OFF, doorDeps } from './local-browser-door-deps.js';
import { BROWSER_CONTROL_ERRORS, BROWSER_INPUT, browserAnswer } from './local-browser-refusals.js';

/** A chat's page, as the query names it; left out, the person's own browser. */
const SESSION = z
  .string()
  .min(1)
  .max(256)
  .optional()
  .describe('Select this chat’s browser page. Omit it for Your browser.');

/** What a door documents besides its success. */
const ERRORS = { ...BROWSER_CONTROL_ERRORS, 404: OFF };

/** The person check's sentence, as the hand routes said it. */
const IN_PERSON: LocalBrowserPersonOnly = 'Only you can do this, from DorkOS.';

/** A schema failure, in the hand routes' one sentence. */
const INPUT_REFUSAL = { detail: BROWSER_INPUT } as const;

/** What a description opens with, for a control that takes a person. */
const PERSON_ONLY =
  'Only the owner, in person, at this computer: no agent, API key or approval token. ';

/** The HTTP surface every control shares, at its own method and path. */
function controlSurface(
  method: 'get' | 'post' | 'delete',
  path: string,
  options: { person?: boolean; query?: readonly string[]; deleteBody?: true } = {}
) {
  return {
    http: {
      method,
      path: `/api/local-browser${path}`,
      audience: 'person' as const,
      callerBar: 'local-browser' as const,
      ...(options.person === false ? {} : { localBrowserPersonOnly: IN_PERSON }),
      ...(options.query ? { query: options.query } : {}),
      ...(options.deleteBody ? { deleteBody: options.deleteBody } : {}),
      inputRefusal: INPUT_REFUSAL,
    },
  };
}

/** The selected page's controls: a chat's, or the person's own browser. */
function selected(deps: CapabilityDeps, sessionId: string | undefined) {
  return doorDeps(deps).controls.personSession(sessionId ?? null).handover;
}

/** Run one control, answering a browser refusal from the closed table. */
function run<T>(deps: CapabilityDeps, id: string, work: () => T | Promise<T>): Promise<T> {
  return browserAnswer(id, work, deps.localBrowserDoorDeps?.refusalOf);
}

/** The common parts of a control's declaration. */
const common = { area: null, areaNote: AREA_NOTE, httpErrors: ERRORS } as const;

const getHandoffState = defineCapability({
  ...common,
  id: 'local-browser.get_handoff_state',
  title: 'Read the current browser handoff',
  description:
    'Reads this computer’s current handoff, whichever chat’s page is selected. It grants no ' +
    'agent access to another chat’s page. Only the owner on this computer.',
  tier: 'observe',
  input: z.object({}),
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('get', '/handoff/state', { person: false }),
  invoke: async (deps) =>
    run(deps, 'local-browser.get_handoff_state', () => doorDeps(deps).controls.handover.state()),
});

const openWindow = defineCapability({
  ...common,
  id: 'local-browser.open_window',
  title: 'Open a browser',
  description:
    PERSON_ONLY +
    'Opens the embedded DorkOS browser or a separate visible window. A sessionId shares the ' +
    'chosen page with that chat; leaving it out keeps human controls only.',
  tier: 'act',
  input: LocalBrowserOpenSchema,
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('post', '/windows'),
  invoke: async (deps, input) =>
    // Typed as an agent's open or a person's; this one is always a person's.
    run(
      deps,
      'local-browser.open_window',
      () => doorDeps(deps).controls.handover.open(input) as Promise<LocalBrowserPersonState>
    ),
});

const selectTab = defineCapability({
  ...common,
  id: 'local-browser.select_tab',
  title: 'Choose the tab shared with the agent',
  description:
    PERSON_ONLY +
    'Shares the chosen tab, so earlier reads of the page no longer count. During a handoff, ' +
    'only the tab already chosen can be chosen.',
  tier: 'act',
  input: z.object({ id: z.string(), sessionId: SESSION }),
  output: LocalBrowserStateSchema,
  surfaces: controlSurface('post', '/tabs/{id}/select', { query: ['sessionId'] }),
  invoke: async (deps, { id, sessionId }) =>
    run(deps, 'local-browser.select_tab', () => selected(deps, sessionId).selectTab(id)),
});

const navigate = defineCapability({
  ...common,
  id: 'local-browser.navigate',
  title: 'Open a web address in the selected tab',
  description:
    PERSON_ONLY +
    'Takes an http or https address, and takes the page from a chat sharing it first, as taking ' +
    'over does. Refused during a handoff. A bare host may ask for one http fallback when the ' +
    'https page can’t connect; a timeout never falls back.',
  tier: 'act',
  input: z
    .object({
      url: z.string().url(),
      httpFallback: z.boolean().optional().describe('Ask for one http fallback for a bare host.'),
      sessionId: SESSION,
    })
    .strict(),
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('post', '/navigate', { query: ['sessionId'] }),
  invoke: async (deps, { url, httpFallback, sessionId }) =>
    run(deps, 'local-browser.navigate', () =>
      selected(deps, sessionId).navigate(url, { httpFallback: httpFallback === true })
    ),
});

const takeOver = defineCapability({
  ...common,
  id: 'local-browser.take_over',
  title: 'Take the page from the agent',
  description:
    PERSON_ONLY +
    'Pauses the chat sharing the page and refuses its every browser call, reads included, until ' +
    'a person resumes, opens or disconnects the browser. Does nothing when no chat shares it, or ' +
    'during a handoff.',
  tier: 'act',
  input: z.object({ sessionId: SESSION }),
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('post', '/take-over', { query: ['sessionId'] }),
  invoke: async (deps, { sessionId }) =>
    run(deps, 'local-browser.take_over', () => selected(deps, sessionId).takeOver()),
});

const stepHistory = defineCapability({
  ...common,
  id: 'local-browser.step_history',
  title: 'Go back or forward in the selected tab',
  description:
    PERSON_ONLY +
    'Goes to the nearest page that way the address rules still allow, skipping refused ones; a ' +
    'refused load leaves the person on the page they were on (`history_refused`). Takes the page ' +
    'from a chat sharing it first, as taking over does. Refused during a handoff.',
  tier: 'act',
  input: z.object({ direction: LocalBrowserHistoryDirectionSchema, sessionId: SESSION }).strict(),
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('post', '/history', { query: ['sessionId'] }),
  invoke: async (deps, { direction, sessionId }) =>
    run(deps, 'local-browser.step_history', () => selected(deps, sessionId).stepHistory(direction)),
});

const pause = defineCapability({
  ...common,
  id: 'local-browser.pause',
  title: 'Pause agent browser actions',
  description:
    'Refuses new and queued agent actions at once; an action already sent may still finish. ' +
    'It only stops, so it takes no person check. Only the owner, at this computer.',
  tier: 'act',
  input: z.object({ sessionId: SESSION }),
  output: LocalBrowserStateSchema,
  surfaces: controlSurface('post', '/pause', { person: false, query: ['sessionId'] }),
  invoke: async (deps, { sessionId }) =>
    run(deps, 'local-browser.pause', () => selected(deps, sessionId).pause()),
});

const resume = defineCapability({
  ...common,
  id: 'local-browser.resume',
  title: 'Resume agent browser actions',
  description:
    PERSON_ONLY +
    'The agent reads the page again before its next action. During a handoff this hands the ' +
    'browser back, and after a take-over it gives the page back to the agent.',
  tier: 'act',
  input: z.object({ sessionId: SESSION }),
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('post', '/resume', { query: ['sessionId'] }),
  invoke: async (deps, { sessionId }) =>
    run(deps, 'local-browser.resume', () => selected(deps, sessionId).resume()),
});

const disconnect = defineCapability({
  ...common,
  id: 'local-browser.disconnect',
  title: 'Disconnect the browser',
  description:
    PERSON_ONLY +
    'Stops sharing at once and closes the pages and windows DorkOS opened, keeping their saved ' +
    'sign-ins. During a handoff it ends the agent’s task, as Stop task does.',
  tier: 'act',
  input: z.object({ sessionId: SESSION }),
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('post', '/disconnect', { query: ['sessionId'] }),
  invoke: async (deps, { sessionId }) =>
    run(deps, 'local-browser.disconnect', () => selected(deps, sessionId).disconnect()),
});

/**
 * A sign-in input with the query's `sessionId` dropped when a handoff names its own chat, as the
 * hand route never read it then. A preprocess, not a refinement: the API description splits these
 * objects into query and body, and zod won't split a refined one.
 */
function dropSessionForHandoff(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const { sessionId: _ignored, ...rest } = value as Record<string, unknown>;
  return rest.handoffId === undefined ? value : rest;
}

/** Refuse all but the two shapes the app sends: a url (with a profile if any), or a handoff alone. */
function urlOrHandoff(value: unknown, ctx: z.core.$RefinementCtx): unknown {
  const sent = dropSessionForHandoff(value);
  const { url, handoffId, profileId } = (sent ?? {}) as Record<string, unknown>;
  const handoff = handoffId !== undefined;
  if (handoff === (url !== undefined) || (handoff && profileId !== undefined))
    ctx.addIssue({ code: 'custom', message: 'Send a url or a handoffId.', input: value });
  return sent;
}

const openSignInWindow = defineCapability({
  ...common,
  id: 'local-browser.open_sign_in_window',
  title: 'Open the plain sign-in window',
  description:
    PERSON_ONLY +
    'Opens installed Chrome, or managed Chromium, on the chosen profile with no debugging ' +
    'channel and password saving off. Send a `url` (https, or http on this computer only), with ' +
    'an optional `profileId`; or a `handoffId`, which opens that handoff’s own page and ignores ' +
    'the sessionId query.',
  tier: 'act',
  input: z.preprocess(
    urlOrHandoff,
    z
      .object({
        url: z.string().url().optional(),
        profileId: LocalBrowserProfileIdSchema.optional(),
        handoffId: z.string().min(1).optional(),
        sessionId: SESSION,
      })
      .strict()
  ),
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('post', '/sign-in-window', { query: ['sessionId'] }),
  invoke: async (deps, { url, profileId, handoffId, sessionId }) =>
    run(deps, 'local-browser.open_sign_in_window', () => {
      if (handoffId !== undefined) return doorDeps(deps).controls.handover.signIn({ handoffId });
      const input: LocalBrowserSignInRequest = {
        url: url as string,
        ...(profileId ? { profileId } : {}),
      };
      return selected(deps, sessionId).signIn(input);
    }),
});

const finishSignIn = defineCapability({
  ...common,
  id: 'local-browser.finish_sign_in',
  title: 'Finish the open sign-in window',
  description:
    PERSON_ONLY +
    'Quits the sign-in window DorkOS opened, so its sign-in saves. Names the handoff it answers, ' +
    'or none for a window no handoff waits on; a handoffId ignores the sessionId query. Answers ' +
    'at once: the state says when it saved or failed.',
  tier: 'act',
  input: z.preprocess(
    dropSessionForHandoff,
    z.object({ handoffId: z.string().min(1).optional(), sessionId: SESSION }).strict()
  ),
  output: z.object({ accepted: z.literal(true) }),
  surfaces: {
    http: {
      ...controlSurface('delete', '/sign-in-window', { query: ['sessionId'], deleteBody: true })
        .http,
      success: 202,
    },
  },
  invoke: async (deps, { handoffId, sessionId }) =>
    run(deps, 'local-browser.finish_sign_in', async () => {
      await (handoffId
        ? doorDeps(deps).controls.handover.finishSignIn(handoffId)
        : selected(deps, sessionId).finishSignIn(undefined));
      return { accepted: true as const };
    }),
});

const handBack = defineCapability({
  ...common,
  id: 'local-browser.hand_back',
  title: 'Hand the browser back to the agent',
  description:
    PERSON_ONLY +
    'Ends the handoff and resumes the agent’s browser, reopening its window if a sign-in closed it.',
  tier: 'act',
  input: LocalBrowserHandoffAnswerSchema,
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('post', '/handoff/hand-back'),
  invoke: async (deps, { handoffId }) =>
    run(deps, 'local-browser.hand_back', () =>
      doorDeps(deps).controls.handover.handBack(handoffId)
    ),
});

const stopHandoff = defineCapability({
  ...common,
  id: 'local-browser.stop_handoff',
  title: 'Stop the task that asked for a person',
  description:
    PERSON_ONLY +
    'Ends the handoff and keeps the browser paused: that chat can’t read or use the browser until ' +
    'a person opens or resumes it again. The app stops the chat itself.',
  tier: 'act',
  input: LocalBrowserHandoffAnswerSchema,
  output: LocalBrowserPersonStateSchema,
  surfaces: controlSurface('delete', '/handoff', { deleteBody: true }),
  invoke: async (deps, { handoffId }) =>
    run(deps, 'local-browser.stop_handoff', () => doorDeps(deps).controls.handover.stop(handoffId)),
});

/** The page and handoff controls, in the order the hand routes declared them. */
export const localBrowserControlCapabilities: readonly CapabilityDefinition[] = [
  getHandoffState,
  openWindow,
  selectTab,
  navigate,
  takeOver,
  stepHistory,
  pause,
  resume,
  openSignInWindow,
  finishSignIn,
  handBack,
  stopHandoff,
  disconnect,
];
