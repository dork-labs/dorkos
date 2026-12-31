/**
 * The facts about a turn that the prompt rules in this folder share, from the one place turn power
 * offers them.
 *
 * @module services/core/prompts/turn-facts
 */
export {
  carriedSourceKey,
  chainOriginOf,
  chatEverSources,
  lastTurnLevelOf,
  originRecordOf,
  ownerMadeAgentAt,
  turnHasNobodyToAsk,
  turnKeyOf,
  turnMomentOf,
  turnReadOutsideWords,
  turnStartedAs,
} from '../turn-power/chain-origin/prompt-turn-facts.js';
