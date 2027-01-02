/**
 * @vitest-environment node
 *
 * Which chats the app closes after their agent moved (spec
 * `space-computer-contract` §9, W18), as startup composes it: over the real
 * bindings, placements, computer records and chat rows. The name is the home's
 * own record of the computer, never anything the computer sent.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sessionMetadata, type Db } from '@dorkos/db';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { registerTestHomes } from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { setAgentHomeRegistry } from '../../../services/core/agent-identity/agent-home.js';
import { setSessionAgentSources } from '../../../services/core/agent-identity/session-agent.js';
import {
  resetAgentPathLookup,
  setAgentPathLookup,
} from '../../../services/mesh/agent-path-lookup.js';
import { ChatComputerBindings } from '../../../services/runs/remote-runs/chat-bindings.js';
import {
  MoveStore,
  PlacementSync,
  installSpaceComputerStore,
  spaceComputerStore,
} from '../../../services/space-computers/index.js';
import { chatStaysOnNow, runStartSources } from '../remote-hand-over.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const AGENT_PATH = '/projects/scout';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const AT = '2026-12-01T00:00:00.000Z';

let db: Db;
let garage: string;
let rented: string;

const link = (name: string) =>
  installSpaceComputerStore(db).createLinked({
    channelComputerId: `box-${name}`,
    name,
    kind: 'added',
    cloudComputerId: null,
    linkedBy: null,
    made: 'linked',
  }).id;
const place = (hostId: string) => new PlacementSync(db).place(AGENT, hostId, AT);
/** The chat ran on a computer. */
const ranOn = (hostId: string) =>
  new ChatComputerBindings(db).bind({
    sessionId: CHAT,
    hostId: hostRefOf(hostId),
    agentId: AGENT,
    runtimeType: 'claude-code',
    boundAt: AT,
  } as never);
/** The chat ran on this home. */
const ranHere = () =>
  db
    .insert(sessionMetadata)
    .values({
      sessionId: CHAT,
      runtime: 'claude-code',
      agentPath: AGENT_PATH,
      createdAt: AT,
    } as never)
    .run();

beforeEach(() => {
  db = createTestDb();
  garage = link('Garage box');
  rented = link('Rented box');
  registerTestHomes([AGENT_PATH]);
  setSessionAgentSources({ liveCwd: () => undefined, db });
  setAgentPathLookup({ getByPath: (path) => (path === AGENT_PATH ? { id: AGENT } : undefined) });
  runStartSources(db, {} as never);
});
afterEach(() => {
  setAgentHomeRegistry(undefined);
  setSessionAgentSources(undefined);
  resetAgentPathLookup();
  db.$client.close();
});

describe('a chat after its agent moved', () => {
  it('stays on the computer it ran on, by the home’s name for it', () => {
    ranOn(garage);
    place(garage);
    expect(chatStaysOnNow(CHAT)).toBeUndefined();
    place(rented);
    expect(chatStaysOnNow(CHAT)).toEqual({ computerName: 'Garage box' });
    spaceComputerStore()!.rename(garage, 'Shed box');
    expect(chatStaysOnNow(CHAT)).toEqual({ computerName: 'Shed box' });
  });

  it('stays there when the agent came home, and opens again when the agent goes back', () => {
    ranOn(garage);
    expect(chatStaysOnNow(CHAT)).toEqual({ computerName: 'Garage box' });
    place(garage);
    expect(chatStaysOnNow(CHAT)).toBeUndefined();
  });

  it('stays on this home, unnamed, when the agent left for another computer', () => {
    ranHere();
    expect(chatStaysOnNow(CHAT)).toBeUndefined();
    place(garage);
    expect(chatStaysOnNow(CHAT)).toEqual({});
  });

  it('stays here when only the message says which agent it is for', () => {
    ranHere();
    db.update(sessionMetadata).set({ agentPath: null }).run();
    place(garage);
    expect(chatStaysOnNow(CHAT)).toBeUndefined();
    expect(chatStaysOnNow(CHAT, AGENT)).toEqual({});
  });

  it('is not closed while the move is only waiting for the old computer', () => {
    ranOn(garage);
    place(garage);
    new MoveStore(db).begin({
      agentId: AGENT,
      fromHostId: garage,
      toHostId: rented,
      askedBy: 'acct_made_up',
    });
    expect(chatStaysOnNow(CHAT)).toBeUndefined();
  });

  it('has no computer to stay on when it never ran, and starts where the agent is', () => {
    place(garage);
    expect(chatStaysOnNow(CHAT)).toBeUndefined();
  });
});
