/**
 * The one rule for whether a chat route change widens who outside may start
 * turns with an agent (DOR-4978, A1 ruling R6, decided by the architect and
 * Security). Both chat route doors call it, never the caller:
 *
 * - `relay.create_binding` and `relay.update_binding` take only changes it
 *   finds narrow or neutral, and refuse a widening one whole;
 * - `relay.widen_binding` takes the widening ones, after the person confirms
 *   it's them, or on the owner's card for an agent.
 *
 * It compares the stored route with the route as it would be after the
 * change, field by field ({@link CHAT_ROUTE_FIELD_RULES}). A new route is
 * compared with the default new route ({@link NEW_CHAT_ROUTE}): the defaults
 * a route gets when nothing more is asked for.
 *
 * **It fails closed.** A field the table does not know, including one added
 * to chat routes later, widens whenever its value changes, until someone
 * classifies it here. The table is typed against every field of a stored
 * route, so a new field also fails the typecheck.
 *
 * The connection-level settings (who may message a bot directly, the group
 * reply mode, the approvers) belong to a connection's own settings, not to a
 * chat route; their writes are held by `routes/relay-adapter-setting-routes.ts`.
 *
 * Lives in `lib/`, not beside the chat routes, because it reads the permission
 * mode ladder Claude Code declares and the shared raise rule for it.
 *
 * @module lib/relay/chat-route-widening
 */
import type { AdapterBinding } from '@dorkos/shared/relay-schemas';
import { modeRaises } from '../../services/core/auth/sessions/network-raise-guard.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../services/runtimes/claude-code/runtime-constants.js';

/** The mode ids a route carries are DorkOS's own; Claude Code declares every one of them. */
const MODES = CLAUDE_CODE_CAPABILITIES.permissionModes;

/** A field's value before and after; `undefined` when the route has none. */
type Judge = (before: unknown, after: unknown) => boolean;

/** A switch that widens only when it turns on. */
const turnsOn: Judge = (before, after) => after === true && before !== true;

/**
 * A chat filter: clearing it reaches every chat, and changing it points the
 * route at another chat. Adding one where there was none narrows.
 */
const filterWidens: Judge = (before, after) => before !== undefined && after !== before;

/** A value that may never change without the widening path: who answers, or where. */
const anyChange: Judge = (before, after) => before !== after;

/** Never widens: what a route is called, or how its chats are kept. */
const neutral: Judge = () => false;

/** A looser permission mode than the one stored. An unknown mode counts as looser. */
const modeLooser: Judge = (before, after) =>
  after !== before &&
  (typeof after !== 'string' ||
    modeRaises(MODES, typeof before === 'string' ? before : undefined, after));

/**
 * How each field of a chat route is judged. Typed against every field of a
 * stored route, so a field added to the schema fails the typecheck until it
 * is classified here; at run time an unlisted field widens on any change.
 */
export const CHAT_ROUTE_FIELD_RULES = {
  // Set by the server, never by a change.
  id: neutral,
  createdAt: neutral,
  updatedAt: neutral,
  // Which connection: a route never moves between connections.
  adapterId: anyChange,
  // Who answers the chat: pointing it at another agent is a widening (a move).
  agentId: anyChange,
  // Which chats reach the agent.
  chatId: filterWidens,
  channelType: filterWidens,
  // How loose a turn from outside runs.
  permissionMode: modeLooser,
  // Whether outside messages reach the agent, and whether it may answer or begin.
  enabled: turnsOn,
  canReceive: turnsOn,
  canReply: turnsOn,
  canInitiate: turnsOn,
  // Turning the chat into a room channel, and which room.
  bridge: (before, after) => after === 'room' && before !== 'room',
  roomId: anyChange,
  // Neutral: the route's name, how its chats are kept, task notices (which only
  // reach a chat the route may begin in), and the chat kind the claim recorded.
  label: neutral,
  sessionStrategy: neutral,
  notifyOnTaskComplete: neutral,
  platformChatType: neutral,
} as const satisfies Record<keyof AdapterBinding, Judge>;

/**
 * The default new route: what a route created with nothing more than its
 * connection and agent gets. A new route is judged against this. It is not the
 * narrowest route: it receives and replies on every chat. Who may message the
 * agent at all is the connection's own setting (its DM rule, group reply mode
 * and channel rules, DOR-5617), held by `routes/relay-adapter-grants.ts`.
 */
export const NEW_CHAT_ROUTE: Readonly<Record<string, unknown>> = Object.freeze({
  permissionMode: 'default',
  enabled: true,
  canReceive: true,
  canReply: true,
  canInitiate: false,
  bridge: 'off',
  roomId: null,
});

/** Whether two values are the same, for a field the table does not know. */
function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The fields whose change from `before` to `after` widens who outside may
 * start turns, in a fixed order. Empty when nothing widens.
 *
 * @param before - The route as stored, or {@link NEW_CHAT_ROUTE} for a new one.
 * @param after - The route as it would be after the change.
 * @internal Exported for testing.
 */
export function wideningFields(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>
): string[] {
  const rules: Readonly<Record<string, Judge>> = CHAT_ROUTE_FIELD_RULES;
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.filter((key) => {
    const rule = Object.hasOwn(rules, key) ? rules[key] : undefined;
    // Fail closed: a field nobody classified widens whenever it changes.
    return rule ? rule(before[key], after[key]) : !same(before[key], after[key]);
  });
}

/**
 * A change as the store applies it: `null` clears a chat filter, and an
 * absent field leaves the stored value. `roomId` keeps `null`, its stored
 * "not bridged" value.
 *
 * @param stored - The route as stored.
 * @param change - The fields the change names.
 */
function routeAfterChange(
  stored: Readonly<Record<string, unknown>>,
  change: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const after: Record<string, unknown> = { ...stored };
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) continue;
    after[key] = value === null && key !== 'roomId' ? undefined : value;
  }
  return after;
}

/**
 * The fields a change to a stored route widens.
 *
 * @param stored - The route as stored.
 * @param change - The fields the change names (`null` clears a filter).
 */
export function updateWidens(
  stored: Readonly<Record<string, unknown>>,
  change: Readonly<Record<string, unknown>>
): string[] {
  return wideningFields(stored, routeAfterChange(stored, change));
}

/**
 * The fields a new route widens, judged against the default new route.
 * Its connection and agent are the route's own, so they are not a change.
 *
 * @param request - The new route as asked for.
 */
export function createWidens(request: Readonly<Record<string, unknown>>): string[] {
  const baseline = {
    ...NEW_CHAT_ROUTE,
    adapterId: request.adapterId,
    agentId: request.agentId,
  };
  return wideningFields(baseline, routeAfterChange(baseline, request));
}

/**
 * The stored route as one comparable value: every field but `updatedAt`. A
 * held change and an agent's card are judged on this, and land only while it
 * still matches.
 *
 * @param route - The route as stored.
 */
export function chatRouteFingerprint(route: AdapterBinding): string {
  const { updatedAt: _updatedAt, ...rest } = route;
  return JSON.stringify(
    Object.keys(rest)
      .sort()
      .map((key) => [key, rest[key as keyof typeof rest]])
  );
}
