/**
 * The forwarding runtimes (spec `space-computer-contract` §6.2, step W8): how
 * the home reads a chat on one of its agent computers. One per computer and
 * runtime type, held in the registry's second slot; it reads only, and the
 * turn port is the door for every turn.
 *
 * @module services/core/hub-relay/forwarding-runtime
 */
import { homeComputers } from '../computer-status/home-computers.js';
import { computerConnection } from '../hub-relay-registry.js';
import { ForwardingRuntimes } from './forwarding-runtimes.js';

/** This home's forwarding runtimes, over its one registry of connections. */
export const forwardingRuntimes = new ForwardingRuntimes(homeComputers, computerConnection);
