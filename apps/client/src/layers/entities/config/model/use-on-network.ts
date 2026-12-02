import { useConfig } from './use-config';

/**
 * Whether this browser reached DorkOS over the network listener (DOR-2969), as
 * `GET /api/config` reports in `callerRoute`. From the network an approval is Allow
 * once or Deny, so approval cards hide "Always allow" there; the server
 * refuses it anyway, this only keeps the card from offering it.
 *
 * Unknown (still loading, or an older server) reads as not the network: the card
 * then offers what it always has, and the server's refusal is the floor.
 *
 * @returns `true` only when the server said this request came over the network.
 */
export function useOnNetwork(): boolean {
  return useConfig().data?.callerRoute === 'wifi';
}
