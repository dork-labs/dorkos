/**
 * What the app calls the computer DorkOS runs on: "this Mac", "your Mac",
 * "this computer" or "your computer". A DorkOS on the web is not a computer of
 * the person's, so there it says "your DorkOS".
 *
 * Mac or computer follows that computer, never the device in the person's hand.
 * "This" needs a sure yes that the person is at it, so anything unknown reads
 * as "your computer".
 *
 * @module entities/config/lib/computer-words
 */
import type { ServerConfig } from '@dorkos/shared/types';

/** What the config says about the computer, either of which may be unread. */
export interface ComputerFacts {
  /** `ServerConfig.platform`, e.g. `darwin-arm64`. */
  platform: ServerConfig['platform'] | undefined;
  /** `ServerConfig.isLocalCaller`: whether this request came from that computer. */
  isLocalCaller: ServerConfig['isLocalCaller'] | undefined;
  /** `ServerConfig.serverRole`: `hub` is a DorkOS on the web. */
  serverRole?: ServerConfig['serverRole'] | undefined;
}

/** The word for the place DorkOS runs. */
type ComputerNoun = 'Mac' | 'computer' | 'DorkOS';

/** The two words for that computer, and the phrases they make. */
export interface ComputerWords {
  /** "Mac" when that computer is a Mac, "DorkOS" on the web, else "computer". */
  noun: ComputerNoun;
  /** "this" only when the person is surely at that computer, else "your". */
  determiner: 'this' | 'your';
  /** Mid-sentence: "this Mac", "your computer". */
  phrase: `${'this' | 'your'} ${ComputerNoun}`;
  /** Starting a sentence or a label: "This Mac", "Your computer". */
  capitalized: `${'This' | 'Your'} ${ComputerNoun}`;
}

/**
 * Word the computer DorkOS runs on from what the config says.
 *
 * @param facts - The config's `platform`, `isLocalCaller` and `serverRole`, as read.
 */
export function computerWords({
  platform,
  isLocalCaller,
  serverRole,
}: ComputerFacts): ComputerWords {
  const isHub = serverRole === 'hub';
  const noun = isHub ? 'DorkOS' : platform?.startsWith('darwin') ? 'Mac' : 'computer';
  const atIt = !isHub && isLocalCaller === true;
  const determiner = atIt ? 'this' : 'your';
  return {
    noun,
    determiner,
    phrase: `${determiner} ${noun}`,
    capitalized: `${atIt ? 'This' : 'Your'} ${noun}`,
  };
}
