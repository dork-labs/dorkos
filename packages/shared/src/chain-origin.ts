/**
 * Who started the chain a turn belongs to (DOR-5645, Security's ruling B2): `team` when the
 * owner's own words or our own agents' words on the owner's chain started it, `stranger` when
 * somebody outside the team did, `unknown` when DorkOS cannot prove either. The server records it
 * (`turn-start-marks.ts`); only the Linear allowance reads it.
 *
 * @module shared/chain-origin
 */

/** Who started a turn's chain. */
export type ChainOrigin = 'stranger' | 'team' | 'unknown';

/**
 * The strictest of several origins: any `stranger` wins, then any `unknown`. `team` only when
 * every one is `team`, and never for none at all.
 *
 * @param origins - The origins to combine.
 */
export function strictestOrigin(origins: Iterable<ChainOrigin>): ChainOrigin {
  let seen = false;
  let unknown = false;
  for (const origin of origins) {
    if (origin === 'stranger') return 'stranger';
    if (origin === 'unknown') unknown = true;
    seen = true;
  }
  return seen && !unknown ? 'team' : 'unknown';
}
