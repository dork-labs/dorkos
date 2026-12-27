/**
 * Every named action (spec `member-checks` §8.5): for each of the 51 class (a)
 * sites, and for a check written on `memberMay` from the start (`pages.use`),
 * the action it asks once its step moves it, the area and tier it is asked at,
 * whether it needs a person member, the caller rule the site keeps beside the
 * member check, and today's refusal code and words.
 *
 * Pure data, read only by `member-gate.ts`, which `memberMay` lives in: other
 * domains import the gate, never this file (the import boundary checks it). Each
 * row keeps its site list, so the steps that move the sites (G7 to G11) can hold
 * that no site is left without a named action.
 *
 * Rows that share a name (`rooms.operate`, for one) agree on area, tier, person
 * and rule; only their sites and today's words differ. `direct_chats.open` and
 * `direct_chats.read` are §8.5's one Direct chats row split by tier, so each
 * site asks at its own (the architect's ruling for G5).
 *
 * @module services/core/member-checks/named-actions
 */
import type { CapabilityTier } from '@dorkos/shared/capabilities';
import type { PermissionAreaId } from '@dorkos/shared/permissions';

/**
 * The caller rule a site keeps beside the member check (§8.5):
 * - `ladder`: §6.3's table, the room resolvers; the member the directory answered.
 * - `account`: with no signed-in account the call passes as today; a signed-in
 *   account must be the Owner member.
 * - `in-person`: today's `accountOwner` fact (`lib/caller-authority.ts`), not an agent.
 * - `receipts`: a signed-in account must be the Owner member, whatever the login
 *   setting, to see the receipts with no owner beside its own, never another
 *   user's; with no account, login off sees all (the operator) and login on is refused.
 */
type CallerRule = 'ladder' | 'account' | 'in-person' | 'receipts';

/** One site a named action serves: a check, or the field copy or wiring that goes with one. */
interface NamedActionSite {
  /** `path:line`, under `apps/server/src/`, as §8.5 lists it. */
  readonly at: string;
  /** A check, or a field copy (`this.x = core.x`) or wiring line that serves the row's check. */
  readonly role: 'check' | 'copy' | 'wiring';
  /** How many checks sit on the line, when more than one. */
  readonly checks?: 2;
}

/** What a site answers today when it refuses, or what it shows instead when it refuses nothing. */
type TodaysAnswer =
  { readonly code: string; readonly words: string } | { readonly refusesNothing: string };

/** Every named action's name. */
export type NamedActionName =
  | 'work_queue.owner_action'
  | 'pages.use'
  | 'search.all_sessions'
  | 'rooms.see_error_detail'
  | 'relay.see_all_receipts'
  | 'direct_chats.open'
  | 'direct_chats.read'
  | 'todos.see_promise_source'
  | 'rooms.see_every_room'
  | 'rooms.operate'
  | 'rooms.rename_system_room'
  | 'rooms.rename_direct_message'
  | 'rooms.seat_agents'
  | 'rooms.write_roster'
  | 'rooms.see_as_operator'
  | 'rooms.export_whole_room'
  | 'rooms.leave_any_room'
  | 'rooms.bridge_chat'
  | 'rooms.merge_any_working_copy'
  | 'rooms.set_up_repo'
  | 'rooms.commit_as_owner'
  | 'rooms.repair_main_checkout';

/**
 * The named actions a room viewer answers (`RoomViewer.may`, G8b Q1): every `rooms.*` action
 * §8.5 places inside the rooms service, G8b's seven and G9's six, so G9 never reopens the
 * viewer. `rooms.see_every_room` and `rooms.operate` are not here: the viewer carries them as
 * its own flags.
 */
export const ROOM_VIEWER_ACTIONS = [
  'rooms.rename_system_room',
  'rooms.rename_direct_message',
  'rooms.seat_agents',
  'rooms.write_roster',
  'rooms.see_as_operator',
  'rooms.export_whole_room',
  'rooms.see_error_detail',
  'rooms.leave_any_room',
  'rooms.bridge_chat',
  'rooms.merge_any_working_copy',
  'rooms.set_up_repo',
  'rooms.commit_as_owner',
  'rooms.repair_main_checkout',
] as const satisfies readonly NamedActionName[];

/** One of the named actions a room viewer answers. */
export type RoomViewerAction = (typeof ROOM_VIEWER_ACTIONS)[number];

/** One row of §8.5. */
export interface NamedActionRow {
  /** The named action the row's sites ask. */
  readonly name: NamedActionName;
  /** The sites, with their field copies and wiring. */
  readonly sites: readonly NamedActionSite[];
  /** The area it is asked at, or `null` for none. */
  readonly area: PermissionAreaId | null;
  /** The tier it is asked at. */
  readonly tier: CapabilityTier;
  /** Whether it needs a person member, so an agent member is refused as today. */
  readonly person: boolean;
  /** The caller rule the site keeps. */
  readonly rule: CallerRule;
  /** For a row asked per call, what its callers name ("who is in a room", ...). */
  readonly naming?: readonly string[];
  /** Today's refusal, or what the site shows instead. */
  readonly today: TodaysAnswer;
}

const check = (at: string): NamedActionSite => ({ at, role: 'check' });
const copy = (at: string): NamedActionSite => ({ at, role: 'copy' });
const OWNER_ONLY_ROOMS = (what: string): TodaysAnswer => ({
  code: 'OPERATOR_ONLY',
  words: `Only you can change ${what}`,
});
const FULLER_ROOM_ERROR: TodaysAnswer = {
  refusesNothing: 'the owner gets the fuller room error',
};
const DIRECT_CHATS: TodaysAnswer = {
  code: 'OPERATOR_ONLY',
  words: 'Only the person who owns DorkOS has Direct chats.',
};
const BRIDGE: TodaysAnswer = { code: 'OPERATOR_ONLY', words: 'Only you can bridge a chat' };

/** The rooms' owner-only actions all keep the ladder and need a person member. */
const rooms = (tier: CapabilityTier) =>
  ({ area: 'rooms', tier, person: true, rule: 'ladder' }) as const;

/** §8.5, row by row, in its order. */
export const NAMED_ACTIONS: readonly NamedActionRow[] = [
  {
    name: 'work_queue.owner_action',
    sites: [
      check('services/work-queue/work-queue-person-capabilities.ts:67'),
      { at: 'services/work-queue/work-queue-wiring.ts:62', role: 'wiring' },
    ],
    area: null,
    tier: 'act',
    person: false,
    rule: 'account',
    today: { code: 'OWNER_ONLY', words: 'Only the owner can do this.' },
  },
  {
    name: 'pages.use',
    sites: [check('services/publishing/page-caller-check.ts:32')],
    area: 'pages',
    tier: 'act',
    person: false,
    rule: 'account',
    today: {
      code: 'PAGE_NOT_FOUND',
      words: 'the sentence of a missing page; page.list answers an empty list',
    },
  },
  {
    name: 'search.all_sessions',
    sites: [{ at: 'routes/search.ts:110', role: 'check', checks: 2 }],
    area: 'messages',
    tier: 'observe',
    person: true,
    rule: 'ladder',
    today: { refusesNothing: "the owner's search covers every session" },
  },
  {
    name: 'rooms.see_error_detail',
    sites: [check('routes/search.ts:120')],
    ...rooms('observe'),
    today: FULLER_ROOM_ERROR,
  },
  {
    name: 'relay.see_all_receipts',
    sites: [check('routes/relay-delivery-receipts.ts:125')],
    area: 'messages',
    tier: 'observe',
    person: false,
    rule: 'receipts',
    today: {
      refusesNothing:
        'a receipt the caller may not read answers not_found, "No delivery status for that message."',
    },
  },
  {
    name: 'direct_chats.open',
    sites: [check('routes/direct-chats.ts:42')],
    ...rooms('act'),
    today: DIRECT_CHATS,
  },
  {
    name: 'direct_chats.read',
    sites: [check('routes/direct-chats.ts:69')],
    ...rooms('observe'),
    today: DIRECT_CHATS,
  },
  {
    name: 'todos.see_promise_source',
    sites: [check('services/todos/todo-http-capabilities.ts:275')],
    area: 'todos',
    tier: 'observe',
    person: false,
    rule: 'in-person',
    today: {
      refusesNothing:
        'a caller that is not the owner in person sees the promise with no source chat',
    },
  },
  {
    name: 'rooms.see_every_room',
    sites: [
      check('services/rooms/service/room-visibility.ts:83'),
      check('services/rooms/service/room-visibility.ts:94'),
      check('services/rooms/service/room-visibility.ts:135'),
      copy('services/rooms/service/room-visibility.ts:35'),
    ],
    ...rooms('observe'),
    today: {
      refusesNothing:
        'the list; a room the viewer may not see answers room_not_found, "That room doesn\'t exist, or you\'re not in it."',
    },
  },
  {
    name: 'rooms.see_every_room',
    sites: [
      check('services/rooms/messages/room-search.ts:172'),
      check('services/rooms/manage/room-directory.ts:129'),
    ],
    ...rooms('observe'),
    today: { refusesNothing: "the owner's search and list cover every room" },
  },
  {
    name: 'rooms.operate',
    sites: [check('services/rooms/service/room-authority.ts:82')],
    ...rooms('act'),
    naming: [
      'who is in a room',
      'how an agent answers in a room',
      'the rooms DorkOS itself depends on',
    ],
    today: OWNER_ONLY_ROOMS('{what}'),
  },
  {
    name: 'rooms.rename_system_room',
    sites: [check('services/rooms/service/room-authority.ts:124')],
    ...rooms('act'),
    today: { code: 'SYSTEM_ROOM', words: 'Only you can rename or archive #{slug}' },
  },
  {
    name: 'rooms.rename_direct_message',
    sites: [check('services/rooms/service/room-authority.ts:162')],
    ...rooms('act'),
    today: {
      code: 'TOOL_RENAME_NOT_IN_DM',
      words:
        'A direct message is named after who is in it, so it cannot be renamed. You can still set its topic.',
    },
  },
  {
    name: 'rooms.seat_agents',
    sites: [check('services/rooms/service/room-authority.ts:246')],
    ...rooms('act'),
    today: { code: 'OPERATOR_ONLY', words: 'Only you can put another agent in a room' },
  },
  {
    name: 'rooms.write_roster',
    sites: [
      check('services/rooms/service/room-authority.ts:323'),
      copy('services/rooms/service/room-authority.ts:65'),
    ],
    ...rooms('act'),
    today: OWNER_ONLY_ROOMS('{what}'),
  },
  {
    name: 'rooms.see_as_operator',
    sites: [
      check('services/rooms/service/room-projection.ts:157'),
      copy('services/rooms/service/room-projection.ts:75'),
    ],
    ...rooms('observe'),
    today: { refusesNothing: "the owner's view of a roster" },
  },
  {
    name: 'rooms.export_whole_room',
    sites: [
      check('services/rooms/messages/room-reads.ts:279'),
      copy('services/rooms/messages/room-reads.ts:75'),
    ],
    ...rooms('observe'),
    today: { refusesNothing: 'the owner exports the whole room, others their part' },
  },
  {
    name: 'rooms.see_error_detail',
    // The profile writes and the read-cursor PUT left this row with DOR-4978: on the mount
    // their room refusals come from a fixed table, with no owner-dependent words. So did a
    // chat's canvas, whose refusals the mount words through `routes/room-route.ts`.
    sites: [
      check('routes/room-route.ts:44'),
      check('services/rooms/handoff/seat-capabilities.ts:46'),
      check('services/rooms/repo/room-setup-capability.ts:88'),
      check('services/rooms/reseat/reseat-capabilities.ts:80'),
      check('services/rooms/reseat/reseat-capabilities.ts:130'),
      check('services/rooms/repo/repo-status-capability.ts:79'),
      check('services/rooms/room-capabilities.ts:592'),
    ],
    ...rooms('observe'),
    today: FULLER_ROOM_ERROR,
  },
  {
    name: 'rooms.operate',
    sites: [
      check('services/rooms/manage/room-membership.ts:98'),
      check('services/rooms/manage/room-membership.ts:344'),
    ],
    ...rooms('act'),
    naming: ['who is in a room'],
    today: OWNER_ONLY_ROOMS('who is in a room'),
  },
  {
    name: 'rooms.operate',
    sites: [check('services/rooms/manage/room-membership.ts:309')],
    ...rooms('act'),
    naming: ['how an agent answers in a room'],
    today: OWNER_ONLY_ROOMS('how an agent answers in a room'),
  },
  {
    name: 'rooms.leave_any_room',
    sites: [
      check('services/rooms/manage/room-membership.ts:379'),
      check('services/rooms/manage/room-membership.ts:395'),
      copy('services/rooms/manage/room-membership.ts:59'),
    ],
    ...rooms('act'),
    today: {
      code: 'OPERATOR_ONLY',
      words:
        'Only you can take yourself out of a room (379); 395 refuses nothing itself and decides whether the leaving rule applies',
    },
  },
  {
    name: 'rooms.operate',
    sites: [check('services/rooms/manage/room-lifecycle.ts:291')],
    ...rooms('act'),
    naming: ['which agent answers what nobody addressed'],
    today: OWNER_ONLY_ROOMS('which agent answers what nobody addressed'),
  },
  {
    name: 'rooms.operate',
    sites: [check('services/rooms/manage/room-lifecycle.ts:344')],
    ...rooms('act'),
    naming: ['the rooms DorkOS itself depends on'],
    today: OWNER_ONLY_ROOMS('the rooms DorkOS itself depends on'),
  },
  {
    name: 'rooms.operate',
    sites: [check('services/rooms/manage/room-updates.ts:127')],
    ...rooms('act'),
    naming: [
      'how much a room may spend on automatic replies',
      'what a room is called, what it is about, or whether it is put away',
    ],
    today: OWNER_ONLY_ROOMS('{what}'),
  },
  {
    name: 'rooms.bridge_chat',
    sites: [
      check('services/rooms/manage/room-bridge-create.ts:212'),
      copy('services/rooms/manage/room-bridge-create.ts:98'),
    ],
    ...rooms('act'),
    today: BRIDGE,
  },
  {
    name: 'rooms.operate',
    sites: [check('services/rooms/manage/room-bridge-lifecycle.ts:116')],
    ...rooms('act'),
    naming: ['whether a chat is connected'],
    today: OWNER_ONLY_ROOMS('whether a chat is connected'),
  },
  {
    name: 'rooms.bridge_chat',
    sites: [
      check('services/rooms/manage/room-bridge-lifecycle.ts:172'),
      copy('services/rooms/manage/room-bridge-lifecycle.ts:82'),
    ],
    ...rooms('act'),
    today: BRIDGE,
  },
  {
    name: 'rooms.merge_any_working_copy',
    sites: [check('services/rooms/repo/room-merge-service.ts:531')],
    ...rooms('destructive'),
    today: { code: 'OPERATOR_ONLY', words: "Only you can merge somebody else's working copy" },
  },
  {
    name: 'rooms.set_up_repo',
    sites: [check('services/rooms/repo/room-repo-service.ts:360')],
    ...rooms('act'),
    today: { refusesNothing: 'a room another author created gets no repo set up, as today' },
  },
  {
    name: 'rooms.commit_as_owner',
    sites: [check('services/rooms/repo/room-repo-service.ts:493')],
    ...rooms('act'),
    today: { refusesNothing: "the owner's commits carry the owner's git name" },
  },
  {
    name: 'rooms.repair_main_checkout',
    sites: [check('services/rooms/repo/room-repo-service.ts:586')],
    ...rooms('destructive'),
    today: { code: 'OPERATOR_ONLY', words: 'Only you can decide what happens to those changes' },
  },
];
