/**
 * The two lists on a chat connection that make someone count as you there
 * (DOR-4595): `approverAllowlist` (who may answer an agent's approval from the
 * chat app) and `dmAllowlist` (who may message your agents directly). Adding an
 * id to either is a lasting grant, so only the owner makes one, after confirming
 * it's them; removing one narrows and stays immediate.
 *
 * The same rule holds for who may start turns in groups (DOR-5616): a wider
 * group reply mode, or a channel turned on, is a raise. Connection settings are
 * compared in the form the connection stores them.
 *
 * @module routes/relay-adapter-grants
 */
import { toIdList } from '@dorkos/relay';
import { DEFAULT_RESPOND_MODE, type RespondMode } from '@dorkos/shared/relay-schemas';
import { normalizeFormConfig } from '../services/relay/adapter-config.js';
import type { AdapterManager } from '../services/relay/adapter-manager.js';

/** The connection settings whose ids act as the owner on that chat app. */
const OWNER_LIST_KEYS = ['approverAllowlist', 'dmAllowlist'] as const;

/** One id a save would add to one of those lists. */
export interface AddedListId {
  /** Which list. */
  list: (typeof OWNER_LIST_KEYS)[number];
  /** The platform user id being added. */
  id: string;
}

/**
 * Every id a save adds to either list, compared with what is stored.
 * A list the save does not name is left as it is.
 *
 * @param incoming - The connection settings as the request sends them.
 * @param existing - The settings as stored, or none for a new connection.
 */
export function addedListIds(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined
): AddedListId[] {
  return OWNER_LIST_KEYS.flatMap((list) => {
    if (!Object.hasOwn(incoming, list)) return [];
    const before = new Set(toIdList(existing?.[list]));
    return toIdList(incoming[list])
      .filter((id) => !before.has(id))
      .map((id) => ({ list, id }));
  });
}

/**
 * The sheet's sentence for those additions: the exact ids, and the connection.
 *
 * @param added - What the save adds.
 * @param connection - The connection's name, already quoted.
 */
function addedListReason(added: readonly AddedListId[], connection: string): string {
  const ids = [...new Set(added.map((entry) => entry.id))].join(', ');
  const approves = added.some((entry) => entry.list === 'approverAllowlist');
  const messages = added.some((entry) => entry.list === 'dmAllowlist');
  const what =
    approves && messages
      ? 'approve and message your agents'
      : approves
        ? 'approve your agents’ requests'
        : 'message your agents';
  return `Let ${ids} ${what} on ${connection}.`;
}

/**
 * Whether a save opens the connection's DMs to anyone: `dmPolicy` moves to
 * anything but `'allowlist'` from a connection that only took listed people,
 * or a new connection starts that way. Open DMs are the whole DM list at once
 * (Security M2 on DOR-4355 M3), so this is a list addition too. A save that
 * doesn't name `dmPolicy` leaves it as it is. A stored value that is absent is
 * read as the schemas' default, `'allowlist'`.
 *
 * @param incoming - The connection settings as the request sends them.
 * @param existing - The settings as stored, or none for a new connection.
 */
export function opensDirectMessages(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined
): boolean {
  if (!Object.hasOwn(incoming, 'dmPolicy')) return false;
  const before = existing?.dmPolicy ?? 'allowlist';
  return incoming.dmPolicy !== 'allowlist' && before === 'allowlist';
}

/**
 * The sheet's sentence for a save that adds people or opens DMs: the exact
 * ids, that anyone may now message, and the connection.
 *
 * @param added - What the save adds to the lists.
 * @param opensDms - Whether it opens the DMs to anyone.
 * @param connection - The connection's name, already quoted.
 */
export function ownerGrantReason(
  added: readonly AddedListId[],
  opensDms: boolean,
  connection: string
): string {
  if (!opensDms) return addedListReason(added, connection);
  const open = `Let anyone message your agents on ${connection}.`;
  return added.length > 0 ? `${open} ${addedListReason(added, connection)}` : open;
}

/** What anything but the owner is told when it adds to one of those lists (`owner_only`). */
export const OWNER_ADDS_LIST_ID_REFUSAL =
  'Only the owner can let someone approve or message agents here.';

/**
 * The stored owner lists and DM rule, as one comparable value. An agent's card
 * is judged on this, and its write lands only while it still matches.
 *
 * @param config - The connection's settings as stored.
 */
function ownerListState(config: Record<string, unknown> | undefined): string {
  return JSON.stringify({
    approverAllowlist: toIdList(config?.approverAllowlist),
    dmAllowlist: toIdList(config?.dmAllowlist),
    dmPolicy: config?.dmPolicy ?? 'allowlist',
  });
}

/** The words for one owner list on a card. */
const LIST_WHAT: Record<(typeof OWNER_LIST_KEYS)[number], string> = {
  approverAllowlist: 'Who may approve',
  dmAllowlist: 'Who may message directly',
};

/** A list of ids for a card, or "Nobody". */
function idsText(ids: readonly string[]): string {
  return ids.length > 0 ? ids.join(', ') : 'Nobody';
}

/**
 * What a save that adds people or opens DMs does, read against what is stored,
 * for an agent's card (DOR-4355 M4). Every word comes from the stored settings
 * and the ids the save names, never from anything else the agent sent.
 *
 * @param incoming - The connection settings as the request sends them.
 * @param existing - The settings as stored.
 * @param card - The connection as `cardConnection` names it.
 */
export function ownerGrantEffect(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined,
  card: { headline: string; note?: string }
): {
  summary: string;
  changes: { what: string; from: string; to: string }[];
  notes?: string[];
} {
  const connection = card.headline;
  const added = addedListIds(incoming, existing);
  const opensDms = opensDirectMessages(incoming, existing);
  const changes = OWNER_LIST_KEYS.filter((list) => added.some((entry) => entry.list === list)).map(
    (list) => ({
      // The headline already names the connection; the box holds only what changes.
      what: LIST_WHAT[list],
      from: idsText(toIdList(existing?.[list])),
      to: idsText(toIdList(incoming[list])),
    })
  );
  if (opensDms) {
    changes.push({
      what: LIST_WHAT.dmAllowlist,
      from: 'Only people on the DM list',
      to: 'Anyone',
    });
  }
  return {
    summary: ownerGrantReason(added, opensDms, connection),
    changes,
    ...(card.note ? { notes: [card.note] } : {}),
  };
}

/**
 * The group reply modes, narrowest first: answer only when mentioned, then also
 * in its own threads, then every message. A save that moves a connection's mode,
 * or one channel's, further along this list lets more people in a group start
 * turns, so it is held as opening DMs is (DOR-5616). There is no "off" mode: a
 * channel is switched off by its own `enabled`, and turning one on is held the
 * same way ({@link channelSwitchRaises}).
 *
 * @internal Exported for testing.
 */
export const GROUP_REPLY_ORDER = [
  'mention-only',
  'thread-aware',
  'always',
] as const satisfies readonly RespondMode[];

/** A mode's place in {@link GROUP_REPLY_ORDER}; a mode it doesn't know is past the widest. */
function replyRank(mode: unknown): number {
  const at = GROUP_REPLY_ORDER.indexOf(mode as RespondMode);
  return at === -1 ? GROUP_REPLY_ORDER.length : at;
}

/** One channel's rule, as far as who may start turns goes. */
type ChannelRule = { enabled?: unknown; respondMode?: unknown };

/** Whether a value is a plain object (not null, not an array). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a value is a set of channel rules: an object whose every value is an object. */
function isChannelRules(value: unknown): value is Record<string, ChannelRule> {
  return isPlainObject(value) && Object.values(value).every(isPlainObject);
}

/** The channel rules a normalized config holds; anything else holds none. */
function channelRules(config: Record<string, unknown> | undefined): Record<string, ChannelRule> {
  const rules = config?.channelOverrides;
  return isChannelRules(rules) ? rules : {};
}

/** Whether a normalized save sends channel rules that are not a set of channel rules. */
function unreadableChannelRules(incoming: Record<string, unknown>): boolean {
  return Object.hasOwn(incoming, 'channelOverrides') && !isChannelRules(incoming.channelOverrides);
}

/**
 * A save's settings in the form the connection stores them (`normalizeFormConfig`,
 * the store's own reading: fields sent as JSON text parsed, blanks dropped), or
 * `null` when they can't be read that way. Connection settings are compared in
 * this form, so the gate reads them as the store and the adapter do.
 *
 * @param config - The settings as the request sends them.
 * @param manifest - Reads the connection kind's manifest, only when a group field is named.
 */
export function storedForm(
  config: Record<string, unknown>,
  manifest: () => ReturnType<AdapterManager['getManifest']>
): Record<string, unknown> | null {
  // Only the group fields are judged here; a save that names neither needs no reading.
  if (!Object.hasOwn(config, 'respondMode') && !Object.hasOwn(config, 'channelOverrides')) {
    return config;
  }
  try {
    const normalized = normalizeFormConfig(config, manifest());
    return isPlainObject(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

/** The per-channel overrides a config holds, as `{ channel: respondMode }`. */
function channelModes(config: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(channelRules(config)).map(([channel, rule]) => [channel, rule.respondMode])
  );
}

/** One group reply mode change, from and to, for a card or a sheet. */
interface GroupReplyRaise {
  /** The channel it applies to, or `undefined` for the whole connection. */
  readonly channel?: string;
  readonly from: unknown;
  readonly to: unknown;
}

/**
 * Every group reply mode a save moves wider, read against what is stored: the
 * connection's own mode and each channel's, a channel with no mode of its own
 * following the connection's. A key the save does not name is left as stored;
 * an unknown mode is wider than any (fail closed).
 *
 * @param incoming - The connection settings as the request sends them.
 * @param existing - The settings as stored, or none for a new connection.
 * @internal Exported for testing.
 */
export function groupReplyRaises(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined
): GroupReplyRaise[] {
  const topBefore = existing?.respondMode ?? DEFAULT_RESPOND_MODE;
  const topAfter = Object.hasOwn(incoming, 'respondMode') ? incoming.respondMode : topBefore;
  const before = channelModes(existing);
  const after = Object.hasOwn(incoming, 'channelOverrides') ? channelModes(incoming) : before;
  const raises: GroupReplyRaise[] = [];
  if (replyRank(topAfter) > replyRank(topBefore)) raises.push({ from: topBefore, to: topAfter });
  for (const channel of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const from = before[channel] ?? topBefore;
    const to = after[channel] ?? topAfter;
    if (replyRank(to) > replyRank(from)) raises.push({ channel, from, to });
  }
  return raises;
}

/** The per-channel overrides a config holds, as `{ channel: enabled }`. */
function channelSwitches(config: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(channelRules(config)).map(([channel, rule]) => [channel, rule.enabled])
  );
}

/** One channel a save turns on: off before, or not listed before. */
interface ChannelSwitchRaise {
  readonly channel: string;
  readonly from: 'off' | 'not listed';
}

/**
 * Every channel a save turns on, read against what is stored (DOR-5616): a
 * channel whose `enabled` goes from false to anything but false, a channel the
 * save newly lists that does not start off, and an off channel it no longer
 * lists (an unlisted channel is on). Turning one off is not here. A
 * save that doesn't name `channelOverrides` leaves them as stored.
 *
 * @param incoming - The connection settings as the request sends them.
 * @param existing - The settings as stored, or none for a new connection.
 */
function channelSwitchRaises(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined
): ChannelSwitchRaise[] {
  if (!Object.hasOwn(incoming, 'channelOverrides')) return [];
  const before = channelSwitches(existing);
  const after = channelSwitches(incoming);
  const on = Object.keys(after).flatMap((channel): ChannelSwitchRaise[] => {
    if (after[channel] === false) return [];
    if (!Object.hasOwn(before, channel)) return [{ channel, from: 'not listed' }];
    return before[channel] === false ? [{ channel, from: 'off' }] : [];
  });
  // A channel that was off and is no longer listed is on again: an unlisted channel is on.
  const unlisted = Object.keys(before)
    .filter((channel) => before[channel] === false && !Object.hasOwn(after, channel))
    .map((channel): ChannelSwitchRaise => ({ channel, from: 'off' }));
  return [...on, ...unlisted];
}

/**
 * Whether a save widens who may start turns in groups: a wider reply mode, a
 * channel on, or settings that can't be read in the stored form (fail closed).
 *
 * @param sent - The save's settings as the request sends them.
 * @param incoming - The save's settings in the stored form, or `null` when unreadable.
 * @param existing - The settings as stored, or none for a new connection.
 */
export function widensGroupReach(
  sent: Record<string, unknown>,
  incoming: Record<string, unknown> | null,
  existing: Record<string, unknown> | undefined
): boolean {
  // Settings the store can't read are a raise when they carry channel rules.
  if (incoming === null) return Object.hasOwn(sent, 'channelOverrides');
  return (
    unreadableChannelRules(incoming) ||
    groupReplyRaises(incoming, existing).length > 0 ||
    channelSwitchRaises(incoming, existing).length > 0
  );
}

/** A mode in plain words for a card. */
function replyWords(mode: unknown): string {
  if (mode === 'mention-only') return 'Only when mentioned';
  if (mode === 'thread-aware') return 'When mentioned, and in its threads';
  if (mode === 'always') return 'Every message';
  return 'A setting DorkOS doesn’t know';
}

/** A channel id short and plain enough to show, or none: an agent may have chosen it. */
function shownChannel(channel: string | undefined): string {
  return channel && /^[A-Za-z0-9_-]{1,40}$/.test(channel)
    ? ` in ${channel}`
    : channel
      ? ' in a channel'
      : '';
}

/**
 * The sheet's sentence for a group reply mode raise.
 *
 * @param name - The connection's name, already quoted.
 */
export function groupReplyReason(name: string): string {
  return `Let your agents answer more group messages on ${name}.`;
}

/**
 * What a save that adds people, opens DMs or widens group replies does, for an
 * agent's card: the list and DM changes as before, then each reply mode change.
 *
 * @param incoming - The connection settings as the request sends them.
 * @param stored - The same settings in the stored form, or `null` when unreadable.
 * @param existing - The settings as stored.
 * @param card - The connection as `cardConnection` names it.
 */
export function grantEffect(
  incoming: Record<string, unknown>,
  stored: Record<string, unknown> | null,
  existing: Record<string, unknown> | undefined,
  card: { headline: string; note?: string }
): ReturnType<typeof ownerGrantEffect> {
  const effect = ownerGrantEffect(incoming, existing, card);
  const readable = stored ?? {};
  const raises = groupReplyRaises(readable, existing);
  const switches = channelSwitchRaises(readable, existing);
  const unreadable =
    stored === null ? Object.hasOwn(incoming, 'channelOverrides') : unreadableChannelRules(stored);
  if (raises.length === 0 && switches.length === 0 && !unreadable) return effect;
  const lists = effect.changes.length > 0;
  return {
    ...effect,
    summary: lists
      ? `${effect.summary} ${groupReplyReason(card.headline)}`
      : groupReplyReason(card.headline),
    changes: [
      ...effect.changes,
      ...raises.map((raise) => ({
        what: `Group replies${shownChannel(raise.channel)}`,
        from: replyWords(raise.from),
        to: replyWords(raise.to),
      })),
      ...switches.map((on) => ({
        what: `Group replies${shownChannel(on.channel)}`,
        from: on.from === 'off' ? 'Off' : 'Not listed',
        to: 'On',
      })),
      ...(unreadable
        ? [{ what: 'Group replies by channel', from: 'As set', to: 'Rules DorkOS can’t read' }]
        : []),
    ],
  };
}

/**
 * The stored owner lists, DM rule and group reply modes, as one comparable value.
 * An agent's card is judged on this, and its write lands only while it still matches.
 *
 * @param config - The connection's settings as stored.
 */
export function grantState(config: Record<string, unknown> | undefined): string {
  return JSON.stringify([
    ownerListState(config),
    config?.respondMode ?? DEFAULT_RESPOND_MODE,
    channelModes(config),
    channelSwitches(config),
  ]);
}
