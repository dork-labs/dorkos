import { OPENCODE_CAPABILITIES } from '../../services/runtimes/opencode/runtime-constants.js';
import { setupObserver } from './setup-observation.js';

const SETUP = {
  directories: ['.agents'],
  files: ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'],
} as const;

/** Observe the OpenCode setup belonging to a registered local agent. */
export const watchOpenCodeSetup = setupObserver('OpenCode', OPENCODE_CAPABILITIES, SETUP);
