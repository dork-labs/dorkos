import { afterEach, describe, expect, it, vi } from 'vitest';

// `currentServerRole()` reads this, so the real role module and checks decide.
const env = vi.hoisted(() => ({ DORKOS_SERVER_ROLE: 'computer', DORKOS_HOST: 'localhost' }));
vi.mock('../../env.js', () => ({ env }));

import { currentServerRole, type ServerRole } from '../../lib/server-role.js';
import { runsSchedules } from '../../services/core/agent-computer/sealed.js';
import {
  isAgentComputer,
  isHub,
  isPersonalComputer,
} from '../../services/core/server-role/role-checks.js';
import { readServerRolePolicy, serverRolePolicy } from '../compose/role-policy.js';

const ROLES: ServerRole[] = ['computer', 'hub', 'agent-computer'];

afterEach(() => {
  env.DORKOS_SERVER_ROLE = 'computer';
  env.DORKOS_HOST = 'localhost';
});

describe('the server role policy', () => {
  it('turns on what each role runs, and binds loopback only on an agent computer', () => {
    const read = (role: ServerRole) => readServerRolePolicy({ role, host: '0.0.0.0' });
    expect(read('computer')).toEqual({
      role: 'computer',
      isHub: false,
      isAgentComputer: false,
      isPersonalComputer: true,
      runsSchedules: true,
      loopbackOnly: false,
      allowsInsecureBind: true,
      bindHost: '0.0.0.0',
    });
    expect(read('hub')).toMatchObject({
      isHub: true,
      isPersonalComputer: false,
      runsSchedules: true,
      loopbackOnly: false,
      allowsInsecureBind: false,
    });
    expect(read('agent-computer')).toMatchObject({
      isAgentComputer: true,
      isPersonalComputer: false,
      runsSchedules: false,
      loopbackOnly: true,
      allowsInsecureBind: false,
    });
  });

  it('is frozen', () => {
    expect(Object.isFrozen(serverRolePolicy())).toBe(true);
  });

  it.each(ROLES)('agrees with the role checks for %s', (role) => {
    env.DORKOS_SERVER_ROLE = role;
    env.DORKOS_HOST = role === 'agent-computer' ? '127.0.0.1' : 'localhost';
    const policy = serverRolePolicy();
    expect(policy.role).toBe(currentServerRole());
    expect(policy.isHub).toBe(isHub());
    expect(policy.isAgentComputer).toBe(isAgentComputer());
    expect(policy.isPersonalComputer).toBe(isPersonalComputer());
    expect(policy.runsSchedules).toBe(runsSchedules());
    expect(policy.bindHost).toBe(env.DORKOS_HOST);
  });

  it('is read once while the role holds', () => {
    expect(serverRolePolicy()).toBe(serverRolePolicy());
  });
});
