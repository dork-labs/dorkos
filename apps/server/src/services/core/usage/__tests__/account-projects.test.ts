/**
 * The account rules' project list, handed in by boot (C23b part 4). A folder nobody could place
 * must never read as "no project", whose account rules are the loosest.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { projectRegistry } from '../../../projects/project-registry.js';
import {
  accountEligibility,
  projectOfFolder,
  type EligibilityConfigReader,
} from '../account-eligibility.js';
import {
  AccountProjectsUnavailableError,
  setAccountProjects,
} from '@dorkos/shared/account-projects';
import { rankAccounts } from '../account-ranking.js';

const CLIENT = { root: '/projects/client-app', name: 'client-app' };
/** Every account is kept to one project. */
const config: EligibilityConfigReader = {
  get: () => ({ claudeCode: { defaultAccountOnlyProjects: [CLIENT.root], accounts: [] } }),
};

afterEach(() => setAccountProjects(projectRegistry));

describe('with no project list handed in', () => {
  it('finds no project, names none and picks no account', async () => {
    setAccountProjects(null);
    await expect(projectOfFolder(process.cwd(), config)).rejects.toThrow(
      AccountProjectsUnavailableError
    );
    expect(() => accountEligibility(config, 'claude-code', 'default', null)).toThrow(
      AccountProjectsUnavailableError
    );
    await expect(rankAccounts({ cwd: process.cwd() } as never)).rejects.toThrow(
      AccountProjectsUnavailableError
    );
  });
});

describe('with one handed in', () => {
  it('asks it, and still reads a failed lookup as no project', async () => {
    setAccountProjects({ nameFor: () => 'named', resolve: async () => CLIENT });
    expect(await projectOfFolder(process.cwd(), config)).toEqual(CLIENT);
    setAccountProjects({
      nameFor: () => 'named',
      resolve: async () => {
        throw new Error('the disk said no');
      },
    });
    expect(await projectOfFolder(process.cwd(), config)).toBeNull();
  });
});
