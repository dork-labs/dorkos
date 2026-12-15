import { z } from 'zod';

import {
  HttpsUrlSchema,
  IdSchema,
  ONE_TIME_CREDENTIAL_META,
  SecretValueSchema,
  TimestampSchema,
} from './primitives.js';
import { PublishAbilityReadSchema } from './publish.js';

/**
 * `POST /v1/instances/publish-credential`: a signed-in DorkOS asks DorkOS
 * Cloud for the key it publishes pages with, so a person never pastes one.
 *
 * **Who may ask.** A linked machine, with its own instance API key, and
 * nothing else. A person's session is refused `403` `forbidden`. The machine
 * is the one the key was issued to; the body names none, so no caller can ask
 * for another machine's key.
 *
 * **One key per machine.** Each linked machine of an account holds its own
 * key, on the one DorkOS Publish account that belongs to the Cloud account.
 * Every machine of the account sees the same pages. Unlinking a machine ends
 * its key.
 *
 * **Every call gives a fresh key and ends the one before.** The service ends
 * the key it last gave this machine in the same step that makes the new one,
 * so a machine holds at most one working key at a time, and a key that may
 * have leaked is replaced by asking again. Two calls at once from one machine
 * leave exactly one key working: the one the later answer carries. A caller
 * asks when it holds no key, or when its key answers `invalid_token`; it does
 * not ask on every start.
 *
 * **What the key may do** is in `abilities`, read as a Publish key's are
 * (`PublishAbilityReadSchema`). A key given this way can read, publish and
 * narrow; it cannot widen who may open a page (`pages:share`) unless the
 * answer says so.
 *
 * **Refusals.** `403` `publish_not_enabled` when DorkOS Publish is not open to
 * this account. It is the same answer whatever the reason, and says nothing
 * about whether the account has published before. `403` `plan_required` when
 * the account may publish but has no active plan now: getting or renewing one
 * lifts it, and the next ask succeeds. `401` `unauthenticated`
 * without a usable instance key; `429` `rate_limited` with `retryAfterMs` when
 * the machine asks too often; `503` `temporarily_unavailable` when the service
 * cannot give keys right now.
 *
 * The body carries nothing today. It is an object rather than absent so a
 * later minor can add an optional field, and an empty body is accepted.
 */
export const PublishCredentialRequestSchema = z
  .object({})
  .describe(
    'A linked machine asking for its DorkOS Publish key. Carries nothing: the machine is the one the instance key names.'
  );

/** A linked machine asking for its DorkOS Publish key. */
export type PublishCredentialRequest = z.infer<typeof PublishCredentialRequestSchema>;

/**
 * A DorkOS Publish key for one machine, and where to use it.
 *
 * `key` is returned once and is a credential: store it as one, never log it,
 * never relay it to a browser. Send it to `apiOrigin` as
 * `Authorization: Bearer <key>`; that service's own contract (`publish.ts`)
 * applies from there, including `GET /v1/publish/key`, which names the same
 * key and account.
 */
export const PublishCredentialSchema = z
  .object({
    key: SecretValueSchema.meta({
      description:
        'The key itself, sent to `apiOrigin` as `Authorization: Bearer <key>`. Returned once. Never log it or return it to a browser.',
      [ONE_TIME_CREDENTIAL_META]: true,
    }),
    keyId: IdSchema.describe(
      'The key`s identifier, the one `GET /v1/publish/key` answers. Never its value.'
    ),
    accountId: IdSchema.describe(
      'The DorkOS Publish account the key belongs to: the same for every machine of this Cloud account.'
    ),
    abilities: z
      .array(PublishAbilityReadSchema)
      .describe('What the key may do. An ability this release does not know grants nothing.'),
    apiOrigin: HttpsUrlSchema.describe(
      'The origin of the DorkOS Publish API the key works on. The `/v1/publish` paths hang off it.'
    ),
    issuedAt: TimestampSchema.describe(
      'When the key was made. The key this machine held before stopped working at the same moment.'
    ),
  })
  .describe(
    'A freshly made DorkOS Publish key for one machine, and the origin it works on. The key is returned once.'
  );

/** A freshly made DorkOS Publish key for one machine. */
export type PublishCredential = z.infer<typeof PublishCredentialSchema>;
