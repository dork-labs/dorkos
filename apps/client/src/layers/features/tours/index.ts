/**
 * The DorkBot living tour (DOR-419): occasion-driven, token-free spotlight tours
 * of real surfaces. This barrel exposes the engine (occasion detection + the
 * seen/declined config bridge) and its runtime host; tour steps render through
 * the shared `TourSpotlight` primitive.
 *
 * @module features/tours
 */

export { TourHost } from './ui/TourHost';
export { TourOfferChips } from './ui/TourOfferChips';
/**
 * Every tour and its ids, for the app test that checks each tour's anchors exist.
 *
 * @internal Exported for testing.
 */
export { TOUR_DEFINITIONS, type TourId } from './model/tour-definitions';
