/**
 * Looks for a secret everywhere a route could leave it (DOR-4978): the answers, the held action and
 * what its sheet shows, the server log, the audit log and the Activity feed. Any route that takes
 * a secret can use it: send a made-up marker as the secret, right and wrong, then ask
 * {@link SecretWatch.places} where the marker turned up.
 *
 * Every place is kept as text that also spells out an error's message and stack, so a secret
 * inside an error is found too.
 *
 * @module routes/__tests__/secret-watch
 */
import { inspect } from 'node:util';
import { auditEvents } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { vi } from 'vitest';

import { logger } from '../../lib/logger.js';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import { peekHeldStepUp } from '../../services/core/auth/step-up/step-up-holds.js';
import { ActivityService } from '../../services/record/activity/activity-service.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { createActivityTee } from '../../services/record/audit/activity-tee.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';

/** One HTTP answer, as supertest gives it. */
interface Answer {
  readonly status: number;
  readonly headers: unknown;
  readonly text: string;
  readonly body: { heldActionId?: string };
}

/** The five places a secret is looked for. */
export type SecretPlace = 'answers' | 'holds' | 'log' | 'audit' | 'activity';

/** Every value in full, functions left as their names. */
const spell = (value: unknown): string =>
  inspect(value, { depth: null, maxStringLength: null, maxArrayLength: null });

/** What {@link watchForSecrets} hands a test. */
export interface SecretWatch {
  /** The Activity feed to give the routes. */
  readonly activity: ActivityService;
  /** The observer boot gives the registry, over the same feed and a real audit log. */
  readonly observer: ReturnType<typeof createCapabilityAttributionObserver>;
  /** Keep one answer, and the hold it names, then hand it back. */
  saw<T extends Answer>(answer: T): T;
  /** Everything written so far, by place. */
  written(): Record<SecretPlace, string>;
  /** The places `secret` turned up in. */
  places(secret: string): SecretPlace[];
  /** Undo the log and audit wiring. */
  stop(): void;
}

/** Start watching: a real audit log in a throwaway database, and the server's own logger. */
export function watchForSecrets(): SecretWatch {
  const db = createTestDb();
  const log = new AuditLog(db);
  const accounts = new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null });
  initAuditTrail({ log, accounts });
  const logs = (['error', 'warn', 'info', 'debug'] as const).map((level) =>
    vi.spyOn(logger, level).mockImplementation(() => undefined)
  );
  // The real feed, copied to the audit log as at boot: an agent's own row gets there that way.
  const activity = new ActivityService(db);
  activity.observe(createActivityTee(log, accounts));
  const emit = vi.spyOn(activity, 'emit');
  const answers: string[] = [];
  const holds: string[] = [];
  const written = (): Record<SecretPlace, string> => ({
    answers: answers.join('\n'),
    holds: holds.join('\n'),
    log: spell(logs.flatMap((spy) => spy.mock.calls)),
    audit: spell(db.select().from(auditEvents).all()),
    activity: spell(emit.mock.calls),
  });
  return {
    activity,
    observer: createCapabilityAttributionObserver(activity),
    saw(answer) {
      answers.push(spell([answer.status, answer.headers, answer.text]));
      const { heldActionId } = answer.body;
      if (heldActionId) holds.push(spell(peekHeldStepUp(heldActionId)));
      return answer;
    },
    written,
    places: (secret) =>
      (Object.entries(written()) as [SecretPlace, string][])
        .filter(([, text]) => text.includes(secret))
        .map(([place]) => place),
    stop() {
      for (const spy of logs) spy.mockRestore();
      resetAuditTrail();
    },
  };
}
