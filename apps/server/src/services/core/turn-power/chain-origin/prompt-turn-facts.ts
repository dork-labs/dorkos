/**
 * What the prompt rules (`core/prompts/`) read of a turn, in one place: who started its chain, what
 * it and its chat read, who made its agent, and whether anybody can answer a card in it.
 *
 * @module services/core/turn-power/chain-origin/prompt-turn-facts
 */
export { originRecordOf } from './origin-records.js';
export { turnKeyOf, turnMomentOf, turnStartedAs } from './turn-moment.js';
export { choseFullAutonomy, turnHasNobodyToAsk } from '../full-autonomy.js';
export { carriedSourceKey } from '../mark-record/mark-source.js';
export { ownerMadeAgentAt } from '../mark-record/trusted-sources.js';
export {
  chatKeyLimit,
  keptGateHolds,
  turnReadOutsideWords,
  wholeChatIsClean,
} from '../outsider-turn.js';
export { lastTurnLevelOf } from '../turn-levels.js';
export { chainOriginOf, chatEverSources } from '../turn-start-marks.js';
