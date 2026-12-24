/**
 * DorkBot's first-run welcome in #team (spec `one-minute-onboarding` §4.2).
 *
 * Posted once: the entry id is kept in `onboarding.welcomeEntryId`, and a later
 * call answers with it without posting again. The welcome is scripted and
 * token-free, and it goes through the room's non-dispatching greeting path
 * (`RoomService.postAgentGreeting`), so it starts no agent turn and raises no
 * notification even though #team seats every agent.
 *
 * @module services/core/onboarding/welcome
 */
import path from 'node:path';
import type { Room, RoomEntry } from '@dorkos/shared/room-schemas';
import { TEAM_ROOM_WELL_KNOWN } from '@dorkos/shared/room-schemas';
import { DORKBOT_OFF_MESSAGE, dorkbotWelcomeText } from '@dorkos/shared/dorkbot-templates';
import type { OnboardingWelcomeResult } from '@dorkos/shared/onboarding-schemas';
import { logConfigWrite } from '../operator/config-write.js';
import { FirstRunError, firstRunClosed, type FirstRunConfigPort } from './first-run.js';

/** The room calls the welcome needs. */
export interface WelcomeRooms {
  /** The room holding a well-known key, or `null`. */
  findWellKnownRoom(key: string): Room | null;
  /** One room's agent members, with their directories. */
  listAgentMembers(roomId: string): { authorId: string; agentPath: string }[];
  /** Post an agent's scripted greeting without waking anyone. */
  postAgentGreeting(
    roomId: string,
    input: { authorId: string; text: string; greeting: 'first-run' }
  ): RoomEntry;
  /** Whether one entry is in one room's log. */
  hasEntry(roomId: string, entryId: string): boolean;
}

/** What posting the welcome needs. Injectable for tests. */
export interface WelcomeDeps {
  /** Config reads and writes. */
  config: FirstRunConfigPort;
  /** The rooms. */
  rooms: WelcomeRooms;
  /** DorkBot's directory. */
  dorkbotPath: string;
  /** What to call the person, when anything says. */
  personName: () => string | null;
  /** Whether DorkBot is on for this server (spec `send-to-an-agent` §13); absent means on. */
  dorkBotOn?: () => boolean;
}

/** DorkBot is off on this server and none is in #team, so there is nobody to welcome you. */
export class WelcomeDorkBotOffError extends Error {
  /** Build the refusal, which says DorkBot is off on this server. */
  constructor() {
    super(DORKBOT_OFF_MESSAGE);
    this.name = 'WelcomeDorkBotOffError';
  }
}

/** #team, or DorkBot's seat in it, is not there to post into yet. */
export class WelcomeUnavailableError extends Error {
  /**
   * Build the refusal.
   *
   * @param message - The sentence a person reads.
   */
  constructor(message: string) {
    super(message);
    this.name = 'WelcomeUnavailableError';
  }
}

/**
 * Post DorkBot's welcome into #team, once, and return its entry.
 *
 * @param deps - The config, the rooms, DorkBot's directory and the name.
 * @throws {FirstRunError} 409 once the first run was finished or dismissed
 *   without a welcome.
 * @throws {WelcomeUnavailableError} 503 when #team or DorkBot's seat in it is
 *   missing.
 * @throws {WelcomeDorkBotOffError} 409 when DorkBot is off on this server and
 *   has no seat in #team.
 */
export function postFirstRunWelcome(deps: WelcomeDeps): OnboardingWelcomeResult {
  const room = deps.rooms.findWellKnownRoom(TEAM_ROOM_WELL_KNOWN);
  if (!room) throw new WelcomeUnavailableError('#team is not ready yet. Try again.');
  const onboarding = deps.config.get('onboarding');
  // A stored id counts only while #team still holds that entry; a stale or
  // foreign one is posted over rather than handed to the chips.
  const stored = onboarding.welcomeEntryId;
  if (stored !== null && deps.rooms.hasEntry(room.id, stored)) {
    return { roomId: room.id, entryId: stored };
  }
  if (firstRunClosed(onboarding)) {
    throw new FirstRunError('onboarding_complete', 'Setup is already finished.');
  }
  const dorkbot = deps.rooms
    .listAgentMembers(room.id)
    .find((member) => path.resolve(member.agentPath) === path.resolve(deps.dorkbotPath));
  // A DorkBot that exists still welcomes you with the switch off; turning it
  // off never removes one (spec `send-to-an-agent` §13.2).
  if (!dorkbot && deps.dorkBotOn?.() === false) throw new WelcomeDorkBotOffError();
  if (!dorkbot) throw new WelcomeUnavailableError('DorkBot is not in #team yet. Try again.');
  // On Own AI, only an AI app still waiting for its sign-in leaves the
  // runtime-default stamp unset, so the stamp says whether agents can reply.
  const aiReady = onboarding.runtimeDefaultSetAt !== null;
  const entry = deps.rooms.postAgentGreeting(room.id, {
    authorId: dorkbot.authorId,
    text: dorkbotWelcomeText(onboarding.firstRunPath, deps.personName(), { aiReady }),
    greeting: 'first-run',
  });
  const next = { ...deps.config.get('onboarding'), welcomeEntryId: entry.id };
  deps.config.set('onboarding', next);
  logConfigWrite('the first-run welcome', 'onboarding', onboarding, next);
  return { roomId: room.id, entryId: entry.id };
}
