/**
 * Import for its effect in a test that drives a socket upgrade, a browser
 * viewer or the relay dialer: it wires the full server's person gate over
 * `core/auth`, as `start()` does at its config step (spec
 * `computer-side-starts-alone` §7.5). Without it every check refuses. It wires
 * the computer owner beside it, as that step does (spec `member-checks` §9.1).
 *
 * @module startup/__tests__/wire-person-gate
 */
import { wirePersonGate } from '../person-gate.js';
import '../../__tests__/wire-computer-owner.js';

wirePersonGate();
