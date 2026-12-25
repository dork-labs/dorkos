/**
 * The account-rule routes' test world (`runtimes-account-eligibility.test.ts`):
 * the app it serves, and the two accounts and Main it starts with.
 */
import type { RequestListener } from 'node:http';
import { createRuntimesRoutes } from '../runtimes.js';
import { wireRuntimeSettingsDoors } from '../runtime-settings-reader.js';
import { runtimeReadsDomain } from '../../services/core/runtime-doors/runtime-read-capabilities.js';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import type { ActivityService } from '../../services/record/activity/activity-service.js';
import type { AccountUsageStore } from '../../services/core/usage/account-usage-store.js';

/**
 * The routes under test: the read and every account-rule write on the capability
 * mount (`runtimes.account_eligibility`, `runtimes.set_project_accounts` and its
 * siblings, `runtimes.keep_credits_out_of_project`, DOR-4978), on REST and `/invoke`.
 *
 * @param emit - Where the writes record their Activity entries.
 */
export function accountRulesListener(emit: ActivityService['emit']): RequestListener {
  wireRuntimeSettingsDoors();
  const registry = composeRegistry([runtimeReadsDomain], { logger: noopLogger });
  return honoGroupListener([
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: runtimeReadsDomain.capabilities,
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
    {
      path: '/api/runtimes',
      routes: createRuntimesRoutes({ activity: { emit } as unknown as ActivityService }),
    },
  ]);
}

/** The `runtimes` section each test starts from: two accounts and no rules. */
export function seedRuntimes(): Record<string, unknown> {
  return {
    claudeCode: {
      accounts: [
        { id: 'work', path: '/claude-work', label: 'Work', onlyProjects: null },
        { id: 'personal', path: '/claude-personal', label: null, onlyProjects: null },
      ],
      defaultAccountOnlyProjects: null,
      projectAccounts: {},
    },
  };
}

/** The usage store's accounts: the two, then Main. */
export function seedAccountStore(): AccountUsageStore {
  return {
    listAccounts: () => [
      { id: 'work', label: 'Work', color: '#111111', implicit: false, routable: true },
      { id: 'personal', label: null, color: '#222222', implicit: false, routable: true },
      { id: 'default', label: 'Main', color: '#333333', implicit: true, routable: true },
    ],
    usageOfAccount: () => ({ state: 'ok', windows: [] }),
  } as unknown as AccountUsageStore;
}
