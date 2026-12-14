import { describe, expect, it, vi } from 'vitest';
import { projectComposioAuthenticationConfigPolicy } from '../authentication-config-policy.js';
import {
  matchesComposioAutomaticAuthenticationPolicy,
  normalizeComposioAuthenticationConfiguration,
} from '../authentication-configuration.js';

const canonical = () => ({
  id: 'ac_synthetic',
  name: 'synthetic',
  toolkit: { slug: 'gmail' },
  auth_scheme: 'OAUTH2',
  is_composio_managed: true,
  type: 'default',
  is_enabled_for_tool_router: false,
  is_connection_revoke_supported: true,
  credentials: {
    client_id: 'SYNTHETIC_CLIENT',
    client_secret: 'PRIVATE_SENTINEL',
    oauth_redirect_uri: 'https://backend.composio.dev/api/v1/auth-apps/add',
    scopes: ['read'],
    user_scopes: [],
  },
  shared_credentials: {},
  tool_access_config: {},
});

describe('managed OAuth policy envelope', () => {
  it('accepts provider app metadata without retaining its values', () => {
    const projected = projectComposioAuthenticationConfigPolicy(canonical());
    expect(projected).toEqual({
      type: 'default',
      scopes: ['read'],
      userScopes: [],
      credentialsEmpty: false,
      routerEnabled: false,
    });
    expect(JSON.stringify(projected)).not.toMatch(
      /PRIVATE_SENTINEL|SYNTHETIC_CLIENT|oauth_redirect/
    );
  });
  it('accepts the documented v3 callback', () => {
    const raw = canonical();
    raw.credentials.oauth_redirect_uri =
      'https://backend.composio.dev/api/v3/toolkits/auth/callback';
    expect(projectComposioAuthenticationConfigPolicy(raw)).toBeDefined();
  });
  it.each([
    { type: 'custom' },
    { is_composio_managed: false },
    { auth_scheme: 'API_KEY' },
    { is_connection_revoke_supported: 'true' },
    { unknown_policy: true },
    { shared_credentials: { token: 'PRIVATE_SENTINEL' } },
    { shared_connection_fields: { api_key: 'PRIVATE_SENTINEL' } },
    { shared_connection_fields: null },
    { shared_connection_fields: [] },
    { proxy_config: { proxy_url: 'https://evil.test' } },
    { tool_access_config: { tools_available_for_execution: ['WRITE'] } },
    { restrict_to_following_tools: ['WRITE'] },
  ])('refuses unsupported or authority-changing envelope %j', (change) => {
    expect(
      projectComposioAuthenticationConfigPolicy({ ...canonical(), ...change })
    ).toBeUndefined();
  });
  it.each([
    { oauth_redirect_uri: 'https://evil.test' },
    { oauth_redirect_uri: 'https://backend.composio.dev.evil.test/api/v1/auth-apps/add' },
    { oauth_redirect_uri: 'https://backend.composio.dev/api/v1/auth-apps/add?next=evil' },
    { oauth_redirect_uri: 'https://backend.composio.dev/api/v1/auth-apps/add/extra' },
    { unknown_secret: 'PRIVATE_SENTINEL' },
    { client_secret: { nested: 'PRIVATE_SENTINEL' } },
    { scopes: null },
  ])('refuses unsupported credential shape %j', (change) => {
    const raw = canonical();
    expect(
      projectComposioAuthenticationConfigPolicy({
        ...raw,
        credentials: { ...raw.credentials, ...change },
      })
    ).toBeUndefined();
  });
});

// Composio's managed Slack app carries one more credential key than other
// managed OAuth apps: Slack's legacy `verification_token`. It is the provider
// app's own material, like `client_secret`, so it is accepted only for Slack
// and its value is never retained.
describe('managed Slack OAuth policy envelope', () => {
  const slack = () => {
    const raw = canonical();
    return {
      ...raw,
      toolkit: { slug: 'slack' },
      credentials: { ...raw.credentials, verification_token: 'SLACK_VERIFICATION_SENTINEL' },
    };
  };

  it('accepts the verification token Composio stores for its managed Slack app', () => {
    const projected = projectComposioAuthenticationConfigPolicy(slack());
    expect(projected).toEqual({
      type: 'default',
      scopes: ['read'],
      userScopes: [],
      credentialsEmpty: false,
      routerEnabled: false,
    });
    expect(JSON.stringify(projected)).not.toMatch(
      /SLACK_VERIFICATION_SENTINEL|verification_token|PRIVATE_SENTINEL/
    );
  });

  it('still refuses the verification token for any other toolkit', () => {
    for (const slug of ['gmail', 'slackbot', 'SLACK', 'discord']) {
      expect(
        projectComposioAuthenticationConfigPolicy({ ...slack(), toolkit: { slug } }),
        slug
      ).toBeUndefined();
    }
  });

  it('refuses the verification token on a Slack config with no toolkit slug', () => {
    const { toolkit: _toolkit, ...withoutToolkit } = slack();
    expect(projectComposioAuthenticationConfigPolicy(withoutToolkit)).toBeUndefined();
  });

  it('refuses a verification token that is not a string', () => {
    const raw = slack();
    expect(
      projectComposioAuthenticationConfigPolicy({
        ...raw,
        credentials: { ...raw.credentials, verification_token: { nested: 'SENTINEL' } },
      })
    ).toBeUndefined();
  });

  it('keeps every other unknown credential key refused for Slack', () => {
    const raw = slack();
    expect(
      projectComposioAuthenticationConfigPolicy({
        ...raw,
        credentials: { ...raw.credentials, signing_secret: 'PRIVATE_SENTINEL' },
      })
    ).toBeUndefined();
  });
});

// The exact envelope Composio returned on 2026-10-15 for the API-key configs
// DorkOS created (PostHog, 1Password, Replicate): `credentials` is not empty,
// it holds an empty scope list. Reading that as "has credentials" refused
// every account-field service at sign-in with a policy mismatch.
describe('custom account-field policy envelope', () => {
  const custom = (credentials: Record<string, unknown>) => ({
    id: 'ac_synthetic',
    name: 'dorkos-default-v1-posthog-synthetic',
    toolkit: { slug: 'posthog' },
    auth_scheme: 'API_KEY',
    is_composio_managed: false,
    type: 'custom',
    status: 'ENABLED',
    is_enabled_for_tool_router: false,
    credentials,
    tool_access_config: {},
  });
  const blueprint = (scheme: 'API_KEY' | 'NO_AUTH') => ({
    toolkit: 'posthog',
    scheme,
    kind: scheme === 'NO_AUTH' ? ('none' as const) : ('fields' as const),
    source: 'account-fields' as const,
    fields: [],
  });
  const toolkit = {
    toolkit: 'posthog',
    enabled: true,
    managedOAuth2: false,
    managedScopes: [],
    managedUserScopes: [],
    methods: [],
  };

  it.each([{}, { scopes: [] }, { scopes: '' }, { scopes: [], user_scopes: [] }])(
    'reads %j as holding no credential',
    (credentials) => {
      expect(projectComposioAuthenticationConfigPolicy(custom(credentials))).toEqual({
        type: 'custom',
        scopes: [],
        userScopes: [],
        credentialsEmpty: true,
        routerEnabled: false,
      });
    }
  );

  it.each([{ scopes: ['read'] }, { scopes: 'read' }, { user_scopes: ['read'] }])(
    'reads %j as holding a credential',
    (credentials) => {
      expect(projectComposioAuthenticationConfigPolicy(custom(credentials))?.credentialsEmpty).toBe(
        false
      );
    }
  );

  it('still refuses any credential key other than scopes', () => {
    expect(
      projectComposioAuthenticationConfigPolicy(custom({ scopes: [], api_key: 'PRIVATE_SENTINEL' }))
    ).toBeUndefined();
  });

  it.each(['API_KEY', 'NO_AUTH'] as const)(
    'lets the automatic %s blueprint Composio created be reused',
    (scheme) => {
      const config = normalizeComposioAuthenticationConfiguration({
        ...custom({ scopes: [] }),
        auth_scheme: scheme,
      });
      expect(matchesComposioAutomaticAuthenticationPolicy(config, toolkit, blueprint(scheme))).toBe(
        true
      );
    }
  );

  it('keeps refusing a blueprint that holds a scope', () => {
    const config = normalizeComposioAuthenticationConfiguration(custom({ scopes: ['read'] }));
    expect(
      matchesComposioAutomaticAuthenticationPolicy(config, toolkit, blueprint('API_KEY'))
    ).toBe(false);
  });
});

// The exact envelope Composio returned on 2026-10-17 when the hosted service
// read back the Vercel and Cloudflare API-key configs it had just created
// (only the ids, names and timestamps are synthetic). The new top-level
// `shared_connection_fields: {}` made every config read look unknown, so each
// sign-in start was refused before it reached the browser.
describe('config read with shared connection fields', () => {
  const read = (slug: string, sharedConnectionFields: unknown = {}) => ({
    auth_scheme: 'API_KEY',
    created_at: '2026-10-17T22:23:39.197Z',
    created_by: '00000000-0000-0000-0000-000000000000',
    credentials: { scopes: [], user_scopes: [] },
    expected_input_fields: [
      {
        description: 'Your API key',
        displayName: 'API Key',
        is_available_as_shared_credentials: false,
        is_secret: true,
        legacy_template_name: 'api_key',
        name: 'generic_api_key',
        required: true,
        type: 'string',
        user_visible: true,
      },
    ],
    id: 'ac_synthetic',
    is_composio_managed: false,
    is_enabled_for_tool_router: false,
    last_updated_at: '2026-10-17T22:23:39.197Z',
    name: `dorkos-default-v1-${slug}-synthetic`,
    no_of_connections: 0,
    restrict_to_following_tools: [],
    shared_connection_fields: sharedConnectionFields,
    shared_credentials: {},
    status: 'ENABLED',
    tool_access_config: {
      tools_for_connected_account_creation: [],
      tools_available_for_execution: [],
    },
    toolkit: { slug },
    type: 'custom',
    uuid: '00000000-0000-0000-0000-000000000000',
  });

  it.each(['vercel', 'cloudflare'])('accepts the empty %s config read', (slug) => {
    expect(projectComposioAuthenticationConfigPolicy(read(slug))).toEqual({
      type: 'custom',
      scopes: [],
      userScopes: [],
      credentialsEmpty: true,
      routerEnabled: false,
    });
  });

  it('accepts the same key on a managed OAuth config read', () => {
    expect(
      projectComposioAuthenticationConfigPolicy({ ...canonical(), shared_connection_fields: {} })
    ).toBeDefined();
  });

  it.each([
    { api_key: 'PRIVATE_SENTINEL' },
    { subdomain: 'acme' },
    { api_key: '' },
    null,
    [],
    'PRIVATE_SENTINEL',
  ])('refuses shared connection fields %j', (fields) => {
    expect(projectComposioAuthenticationConfigPolicy(read('vercel', fields))).toBeUndefined();
  });
});

// Composio added `managed_app_id` and `keyring_routed` to config reads in
// December 2026. Refusing them as unknown keys stopped every sign-in start,
// PostHog first.
describe('config read with managed app id and keyring routing', () => {
  const apiKey = (credentials: Record<string, unknown> = { scopes: [] }) => ({
    id: 'ac_synthetic',
    name: 'dorkos-default-v1-posthog-synthetic',
    toolkit: { slug: 'posthog' },
    auth_scheme: 'API_KEY',
    is_composio_managed: false,
    type: 'default',
    is_enabled_for_tool_router: false,
    credentials,
    tool_access_config: {},
    managed_app_id: null,
    keyring_routed: false,
  });
  const managed = () => ({ ...canonical(), managed_app_id: 'ma_test', keyring_routed: false });

  function refusal(raw: unknown) {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(projectComposioAuthenticationConfigPolicy(raw)).toBeUndefined();
      return warn.mock.calls[0]?.[1];
    } finally {
      warn.mockRestore();
    }
  }

  it('accepts the PostHog API-key config read as holding no credential', () => {
    expect(projectComposioAuthenticationConfigPolicy(apiKey())).toEqual({
      type: 'default',
      scopes: [],
      userScopes: [],
      credentialsEmpty: true,
      routerEnabled: false,
    });
  });

  it("accepts a managed OAuth config read naming Composio's managed app", () => {
    const projected = projectComposioAuthenticationConfigPolicy(managed());
    expect(projected).toBeDefined();
    expect(JSON.stringify(projected)).not.toMatch(/ma_test/);
  });

  it('accepts a managed OAuth config read not linked to a managed app', () => {
    expect(
      projectComposioAuthenticationConfigPolicy({ ...managed(), managed_app_id: null })
    ).toEqual({
      type: 'default',
      scopes: ['read'],
      userScopes: [],
      credentialsEmpty: false,
      routerEnabled: false,
    });
  });

  it.each([
    { kind: 'API-key', change: { keyring_routed: true } },
    { kind: 'API-key', change: { keyring_routed: null } },
    { kind: 'managed', change: { keyring_routed: true } },
    { kind: 'API-key', change: { managed_app_id: 'ma_test' } },
    { kind: 'managed', change: { managed_app_id: 42 } },
    { kind: 'managed', change: { managed_app_id: '' } },
    { kind: 'managed', change: { managed_app_id: 'x'.repeat(201) } },
    // Each managed condition alone must still keep a string id out.
    { kind: 'managed', change: { type: 'custom' }, keys: ['managed_app_id'] },
    { kind: 'managed', change: { is_composio_managed: false }, keys: ['managed_app_id'] },
  ])('refuses on a $kind config the shape $change', ({ kind, change, keys }) => {
    const base = kind === 'managed' ? managed() : apiKey();
    expect(refusal({ ...base, ...change })).toMatchObject({
      reason: 'unsupported_policy_shape',
      // The managed fixture's client credentials are refused alongside it.
      keys: keys ? expect.arrayContaining(keys) : Object.keys(change),
    });
  });

  it('still refuses any other new top-level key', () => {
    expect(refusal({ ...apiKey(), region: 'us' })).toMatchObject({
      reason: 'unsupported_policy_keys',
      keys: ['region'],
    });
  });

  it.each([{ scopes: ['read'] }, { scopes: [], api_key: 'PRIVATE_SENTINEL' }])(
    'reads credentials %j the same with or without the new keys',
    (credentials) => {
      const { managed_app_id: _id, keyring_routed: _routed, ...without } = apiKey(credentials);
      const before = projectComposioAuthenticationConfigPolicy(without);
      expect(before?.credentialsEmpty).not.toBe(true);
      expect(projectComposioAuthenticationConfigPolicy(apiKey(credentials))).toEqual(before);
    }
  );
});
