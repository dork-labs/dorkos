/** An agent computer that already holds every mark its runs carry, so no answer is kept back. */
import { afterEach, beforeEach } from 'vitest';
import {
  installRemoteRunRules,
  type RemoteRunRules,
} from '../../../services/core/hub-relay/rules-copy/remote-run-rules.js';

/** Give each test of a file such a computer. */
export function holdsEveryMark(): void {
  beforeEach(() =>
    installRemoteRunRules({
      keeps: () => true,
      marksArrived: async () => true,
      letsGoOn: () => false,
    } as unknown as RemoteRunRules)
  );
  afterEach(() => installRemoteRunRules(null));
}
