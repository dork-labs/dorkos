/**
 * The sentences the Relay and connection routes share (DOR-4979): one fixed
 * sentence per case, never an error's own text, an id or an address the
 * caller sent. The cause goes to the log.
 *
 * @module routes/relay-problems
 */

// The sentences the setup reads on the mount answer too, kept in one place.
export {
  BINDING_NOT_FOUND,
  BINDINGS_STARTING,
} from '../services/relay/setup-reads/relay-setup-words.js';

/** This server keeps no delivery traces. */
export const TRACING_OFF = 'Delivery tracing is off here.';
