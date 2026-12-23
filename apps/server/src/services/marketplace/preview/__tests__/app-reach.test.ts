/**
 * What a new version of one mini app reaches that the installed one did not
 * (DOR-4852): the update card lists this first, or says nothing is new. The
 * permission set is compared exactly as Activity compares it.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { appReachAdded, type AppReach } from '../app-reach.js';

/** A separately running app that reaches `net`. */
function apart(net: string[] = [], extra: Partial<AppReach> = {}): AppReach {
  return {
    set: { runtime: 'subprocess', net, run: [], agents: false, slots: ['sidebar.tabs'] },
    hasServer: true,
    secrets: [],
    hosts: [],
    ...extra,
  };
}

/** An app whose server half runs inside DorkOS. */
const inside = (extra: Partial<AppReach> = {}): AppReach =>
  apart([], {
    set: { runtime: 'in-process', net: [], run: [], agents: false, slots: ['sidebar.tabs'] },
    ...extra,
  });

describe('appReachAdded', () => {
  it('finds nothing new when only the code behind the same reach changed', () => {
    expect(appReachAdded(apart(['api.example.com']), apart(['api.example.com']))).toEqual([]);
  });

  it('names each new host, program, agent grant, app, place, wake and secret', () => {
    const after = apart([], {
      set: {
        runtime: 'subprocess',
        net: ['api.example.com', 'mail.example.com'],
        run: ['git', 'bash'],
        agents: true,
        apps: ['tasks'],
        slots: ['sidebar.tabs', 'dashboard.sections'],
        wakes: true,
      },
      secrets: ['MAIL_TOKEN'],
    });
    expect(appReachAdded(apart(['api.example.com']), after)).toEqual([
      'Can now connect to: "mail.example.com"',
      'Can now run: "git", "bash"',
      'Can run "bash", which can run any program.',
      'Can now message your agents and start chats.',
      'Can now use the apps: "tasks"',
      'Shows in new places: "dashboard.sections"',
      'Can now wake chats.',
      'Asks for new secrets: "MAIL_TOKEN"',
    ]);
  });

  it('says a new data proxy host gets a stored secret, whatever the runtime', () => {
    const before = apart([], {
      proxy: { origin: 'https://api.vendor.example', secret: 'API_KEY' },
    });
    const after = apart([], { proxy: { origin: 'https://other.example', secret: 'API_KEY' } });
    expect(appReachAdded(before, after)).toEqual([
      'Sends the secret "API_KEY" to "https://other.example"',
    ]);
  });

  it('says a screens-only app that gains server code inside DorkOS gets full access', () => {
    expect(appReachAdded(inside({ hasServer: false }), inside())).toEqual([
      'Adds server code that runs inside DorkOS, with full access to this computer.',
    ]);
  });

  it('lists every host a screens-only app’s new separate server half asks for', () => {
    expect(appReachAdded(inside({ hasServer: false }), apart(['api.example.com']))).toEqual([
      'Adds server code that runs separately from DorkOS.',
      'Can now connect to: "api.example.com"',
    ]);
  });

  it('says server code moving inside DorkOS is new reach', () => {
    expect(appReachAdded(apart(['api.example.com']), inside())).toEqual([
      'Moves its server code inside DorkOS, with full access to this computer.',
    ]);
  });

  // Purpose: only the event types the yes did not see are named, in plain words (DOR-5311).
  it('names new connection events by service, in plain words', () => {
    const withEvents = (events: Record<string, string[]>) =>
      apart([], {
        set: { ...apart().set, connectionEvents: events },
      });
    expect(
      appReachAdded(
        withEvents({ github: ['push'] }),
        withEvents({ github: ['pull_request.opened', 'push'] })
      )
    ).toEqual(['Can now receive these events from "github": "Pull request opened"']);
  });
});
