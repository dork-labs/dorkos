/**
 * How DorkOS reaches apps, as capabilities the mount serves on
 * `/api/connectors/providers` (connector-completion spec, DOR-4978):
 *
 * | Capability                       | Path                                                    |
 * | -------------------------------- | ------------------------------------------------------- |
 * | `connectors.list_providers`      | `GET /api/connectors/providers`                         |
 * | `connectors.save_provider_key`   | `PUT /api/connectors/providers/{provider}/credential`    |
 * | `connectors.remove_provider_key` | `DELETE /api/connectors/providers/{provider}/credential` |
 *
 * All three answer the connector store's `503` first (`http.precheck:
 * 'connector-store'`), as the providers group's migration gate did. The list is
 * open to every caller the session gate let in, as the hand route was: the
 * statuses carry no secret and no credential reference. Changing a key is the
 * owner's alone (`http.callerBar: 'account-owner'`, DOR-2678): never an agent,
 * and with login on never another signed-in account, and never from the network.
 * Removing one answers at once; saving one waits for the owner to confirm it's
 * them (DOR-4355), since a saved key decides which account every connection's
 * calls go out on. None has an MCP surface.
 *
 * **The key itself** goes straight into the encrypted {@link CredentialStore}: the
 * held statement names the provider only, no answer or log line carries it, and
 * the mount drops it from the request once the input is read (`http.secretBody`).
 *
 * @module services/connectors/provider-keys/provider-key-capabilities
 */
import { z } from 'zod';
import type { AccountOwnerCopy } from '@dorkos/shared/capabilities';
import { ConnectorProvidersResourceSchema } from '@dorkos/shared/connector-resource-schemas';
import { ConnectorProviderStatusSchema } from '@dorkos/shared/connector-provider';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CredentialStore } from '../../core/credential-provider.js';
import { logger } from '../../../lib/logger.js';
import type { ConnectorProviderBootstrapper } from '../bootstrap.js';
import { logUnknownFailure, orUnknownFailure } from '../unknown-failure.js';

/** What these doors read and write: what the providers group holds. */
interface ProviderKeyDeps {
  /** The provider lifecycle owner: names each key, reloads a provider, reports statuses. */
  readonly bootstrapper: Pick<
    ConnectorProviderBootstrapper,
    'listStatuses' | 'appConnections' | 'credentialNameFor' | 'reload'
  >;
  /** The encrypted write-only store the keys are kept in. */
  readonly credentialStore: Pick<CredentialStore, 'delete' | 'put'>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The provider statuses and the key writes on `/api/connectors/providers` (DOR-4978). */
    providerKeyDeps?: ProviderKeyDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function providerKeyDepsOf(deps: CapabilityDeps): ProviderKeyDeps {
  if (!deps.providerKeyDeps) throw new Error('The provider doors are unavailable.');
  return deps.providerKeyDeps;
}

/** `connectors.list_providers`: every provider's setup status and the ways to reach apps. */
const listProvidersCapability = defineCapability({
  id: 'connectors.list_providers',
  title: 'See how DorkOS reaches apps',
  description:
    'Each way DorkOS can reach apps: whether its key is saved and it registered, how it holds sign-ins, ' +
    'and the error when a saved key was refused. `appConnections` lists every way set up to ' +
    'reach apps and names the one new apps use. Never carries a secret.',
  tier: 'observe',
  area: null,
  areaNote: 'how this computer reaches apps; the statuses carry no secret',
  input: z.object({}),
  output: ConnectorProvidersResourceSchema,
  surfaces: {
    http: {
      method: 'get',
      path: '/api/connectors/providers',
      stability: 'stable',
      precheck: 'connector-store',
    },
  },
  invoke: async (deps) => {
    const { bootstrapper } = providerKeyDepsOf(deps);
    return orUnknownFailure('connectors.list_providers', async () => {
      const [providers, appConnections] = await Promise.all([
        bootstrapper.listStatuses(),
        bootstrapper.appConnections(),
      ]);
      return { providers, appConnections };
    });
  },
});

/** What the bar says to a caller who may not change keys, as the hand route worded it. */
const OWNER_ONLY = {
  personOnly: 'Only you can change the keys DorkOS uses to reach apps, in the app.',
  ownerOnly: 'Only the owner of this DorkOS can change the keys it uses.',
} as const satisfies AccountOwnerCopy;

/** The key writes' own refusals: an unknown kind of key, and a failure as a `500`. */
const SAYS = {
  PROVIDER_KEY_NOT_USED: 'DorkOS doesn’t use a key of this kind. Nothing was saved.',
  PROVIDER_KEY_SAVE_BROKE: 'DorkOS hit an error. It’s in the server log.',
  PROVIDER_KEY_NOT_STARTED: 'The key was saved, but DorkOS couldn’t start using it. Try again.',
  PROVIDER_KEY_UNKNOWN: 'DorkOS doesn’t use a key of this kind. Nothing was removed.',
  PROVIDER_KEY_REMOVE_BROKE: 'DorkOS hit an error. It’s in the server log.',
} as const;

/** Refuse with one of {@link SAYS}. */
function refuse(code: keyof typeof SAYS): never {
  throw new CapabilityToolError({ code, error: SAYS[code] });
}

/** The way to reach apps the path names. */
const Provider = z.string().describe('The way to reach apps, like `composio`.');

/**
 * What a save sends. Whitespace around the key is dropped; a control character left inside it is
 * refused.
 */
const ProviderKeySchema = z.object({
  secret: z
    .string()
    .trim()
    .min(1)
    .refine((key) => !/\p{Cc}/u.test(key), {
      message: 'A key can’t hold a line break or other control character',
    })
    .describe('The key. Spaces and line breaks around it are removed.'),
});

const SAVE_KEY_ID = 'connectors.save_provider_key';

/**
 * Check a save as its hand route did: the kind of key first, then the body.
 *
 * @throws CapabilityToolError `PROVIDER_KEY_NOT_USED` for a kind DorkOS has no key for.
 * @throws ZodError For a body that fails its checks, answered with its `issues` and no value.
 */
function readSave(deps: CapabilityDeps, { provider, key }: { provider: string; key?: unknown }) {
  const credentialName = providerKeyDepsOf(deps).bootstrapper.credentialNameFor(provider);
  if (!credentialName) refuse('PROVIDER_KEY_NOT_USED');
  return { credentialName, secret: ProviderKeySchema.parse(key ?? {}).secret };
}

/** `connectors.save_provider_key`: save the key DorkOS reaches apps with, and start using it. */
const saveProviderKeyCapability = defineCapability({
  id: SAVE_KEY_ID,
  title: 'Save a key for reaching apps',
  description:
    'Saves the key for one way of reaching apps, encrypted, starts using it with no restart, and ' +
    'answers with the fresh status, never the key. Waits for the owner to confirm it’s them ' +
    '(`428`). Only the owner of this DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own keys; agents never change them',
  // The body stays one open field, so an unknown kind of key is answered before a bad body.
  input: z.object({ provider: Provider, key: z.unknown() }),
  httpBody: ProviderKeySchema,
  output: ConnectorProviderStatusSchema,
  httpErrors: {
    400: {
      description:
        '`invalid_request`: DorkOS doesn’t use a key of this kind, or the key is empty or has a ' +
        'control character inside it.',
      says: {
        PROVIDER_KEY_NOT_USED: { code: 'invalid_request', detail: SAYS.PROVIDER_KEY_NOT_USED },
      },
    },
    500: {
      description: '`internal_error`: the key could not be saved, or was saved but not started.',
      says: {
        PROVIDER_KEY_SAVE_BROKE: { code: 'internal_error', detail: SAYS.PROVIDER_KEY_SAVE_BROKE },
        PROVIDER_KEY_NOT_STARTED: {
          code: 'internal_error',
          detail: SAYS.PROVIDER_KEY_NOT_STARTED,
        },
      },
    },
  },
  surfaces: {
    http: {
      method: 'put',
      path: '/api/connectors/providers/{provider}/credential',
      stability: 'stable',
      precheck: 'connector-store',
      bodyField: 'key',
      secretBody: true,
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: OWNER_ONLY,
      stepUp: { kind: 'setting', subject: 'the keys DorkOS uses to reach apps' },
    },
  },
  stepUpHold: {
    action: 'connection.credential',
    statement: (deps, input) => {
      readSave(deps, input);
      const { provider } = input;
      return {
        target: provider,
        input: { op: 'save-key', provider },
        reason: `Save a new ${provider} key for reaching your apps.`,
      };
    },
  },
  invoke: async (deps, input) => {
    const { bootstrapper, credentialStore } = providerKeyDepsOf(deps);
    const { credentialName, secret } = readSave(deps, input);
    try {
      await credentialStore.put(credentialName, secret);
    } catch (err) {
      logUnknownFailure({ id: SAVE_KEY_ID }, err);
      refuse('PROVIDER_KEY_SAVE_BROKE');
    }
    try {
      return await bootstrapper.reload(input.provider);
    } catch {
      // Nothing of the error: it could hold something made from the key.
      logger.error('[Connectors] Provider reload failed after credential save', {
        provider: input.provider,
      });
      refuse('PROVIDER_KEY_NOT_STARTED');
    }
  },
});

/** `connectors.remove_provider_key`: forget the key DorkOS reaches apps with. */
const removeProviderKeyCapability = defineCapability({
  id: 'connectors.remove_provider_key',
  title: 'Remove a key for reaching apps',
  description:
    'Removes the saved key for one way of reaching apps, stops using it, and answers with the ' +
    'fresh status. Removing a key that isn’t there answers the same. Only the owner of this ' +
    'DorkOS, in the DorkOS app.',
  tier: 'act',
  area: null,
  areaNote: 'the owner’s own keys; agents never change them',
  input: z.object({ provider: Provider }),
  output: ConnectorProviderStatusSchema,
  httpErrors: {
    400: {
      description: '`invalid_request`: DorkOS doesn’t use a key of this kind.',
      says: {
        PROVIDER_KEY_UNKNOWN: { code: 'invalid_request', detail: SAYS.PROVIDER_KEY_UNKNOWN },
      },
    },
    500: {
      description: '`internal_error`: the key could not be removed, or its status not read.',
      says: {
        PROVIDER_KEY_REMOVE_BROKE: {
          code: 'internal_error',
          detail: SAYS.PROVIDER_KEY_REMOVE_BROKE,
        },
      },
    },
  },
  surfaces: {
    http: {
      method: 'delete',
      path: '/api/connectors/providers/{provider}/credential',
      stability: 'stable',
      precheck: 'connector-store',
      audience: 'person',
      callerBar: 'account-owner',
      accountOwnerCopy: OWNER_ONLY,
    },
  },
  invoke: async (deps, { provider }) => {
    const { bootstrapper, credentialStore } = providerKeyDepsOf(deps);
    const credentialName = bootstrapper.credentialNameFor(provider);
    if (!credentialName) refuse('PROVIDER_KEY_UNKNOWN');
    try {
      // Idempotent: the store's delete is safe when the name is absent, and the
      // reload simply reports unconfigured, so a missing key still answers 200.
      await credentialStore.delete(credentialName);
      return await bootstrapper.reload(provider);
    } catch (err) {
      logUnknownFailure({ id: 'connectors.remove_provider_key' }, err);
      refuse('PROVIDER_KEY_REMOVE_BROKE');
    }
  },
});

/** The provider statuses and the key writes, served on `/api/connectors/providers` by the mount. */
export const providerKeyDomain: CapabilityDomain = {
  name: 'connectors',
  assertDeps: providerKeyDepsOf,
  capabilities: [listProvidersCapability, saveProviderKeyCapability, removeProviderKeyCapability],
};
