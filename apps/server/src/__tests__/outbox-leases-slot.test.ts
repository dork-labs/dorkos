/**
 * The room outbox lease slot (DOR-5217; Security t2d). Only startup's core-stores step may fill
 * it, and the steps that build rooms and report-back refuse to boot while it is empty, so the
 * empty slot (every boot may write every row) stays a unit-test case. The lint half is linted
 * with the package's real config, so a block that drops the ban or a file that widens the
 * exemption fails here.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { afterEach, describe, expect, it } from 'vitest';
import {
  setOutboxLeases,
  type OutboxLeases,
} from '../services/rooms/handoff/outbox/outbox-leases.js';
import { requireOutboxLeases } from '../startup/steps/core-stores.js';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd: SERVER });

/** How many times the slot ban fires on `code` linted as if it were the file at `path`. */
async function slotBans(path: string, code: string): Promise<number> {
  const [result] = await eslint.lintText(code, { filePath: `${SERVER}${path}` });
  return result.messages.filter(
    (message) =>
      message.ruleId === '@typescript-eslint/no-restricted-imports' &&
      message.message.includes('outbox lease slot')
  ).length;
}

const FROM_SERVICES =
  "import { setOutboxLeases } from '../rooms/handoff/outbox/outbox-leases.js';\nsetOutboxLeases(undefined);\n";
const SIBLING =
  "import { setOutboxLeases } from './outbox-leases.js';\nsetOutboxLeases(undefined);\n";
const FROM_SRC =
  "import { setOutboxLeases } from './services/rooms/handoff/outbox/outbox-leases.js';\nsetOutboxLeases(undefined);\n";
const FROM_STEPS =
  "import { setOutboxLeases } from '../../services/rooms/handoff/outbox/outbox-leases.js';\nsetOutboxLeases(undefined);\n";
const READS =
  "import { heldHere, outboxLeases } from './outbox-leases.js';\nexport const a = [heldHere, outboxLeases];\n";

describe('the room outbox lease slot', () => {
  it('refuses setOutboxLeases everywhere in the server but startup core-stores', async () => {
    // Purpose: fails if a block that sets the rule drops the ban, or the exemption widens.
    expect(await slotBans('src/services/session/example.ts', FROM_SERVICES)).toBe(1);
    expect(await slotBans('src/services/rooms/handoff/outbox/example.ts', SIBLING)).toBe(1);
    expect(await slotBans('src/services/spaces/example.ts', FROM_SERVICES)).toBe(1);
    expect(await slotBans('src/example.ts', FROM_SRC)).toBe(1);
    expect(await slotBans('src/routes/example.ts', FROM_STEPS)).toBe(1);
    expect(await slotBans('src/lib/http/example.ts', FROM_STEPS)).toBe(1);
    expect(await slotBans('src/startup/steps/rooms.ts', FROM_STEPS)).toBe(1);
    expect(await slotBans('src/startup/steps/capabilities.ts', FROM_STEPS)).toBe(1);
    expect(await slotBans('src/startup/person-gate.ts', FROM_STEPS.replace('../../', '../'))).toBe(
      1
    );
    expect(
      await slotBans('src/startup/member-directory.ts', FROM_STEPS.replace('../../', '../'))
    ).toBe(1);
    expect(await slotBans('src/startup/steps/core-stores.ts', FROM_STEPS)).toBe(0);
  });

  it('leaves the slot’s reads alone, and tests may set it', async () => {
    expect(await slotBans('src/services/rooms/handoff/outbox/example.ts', READS)).toBe(0);
    expect(await slotBans('src/services/rooms/__tests__/example.test.ts', FROM_SERVICES)).toBe(0);
  });
});

describe('the boot check', () => {
  afterEach(() => setOutboxLeases(undefined));

  it('refuses to build rooms or report-back with no leases registered', () => {
    // Purpose: fails if a host could boot with the test-only empty slot.
    setOutboxLeases(undefined);
    expect(() => requireOutboxLeases('the rooms')).toThrow(/outbox leases are not registered/);
    expect(() => requireOutboxLeases('report-back')).toThrow(/before report-back/);
  });

  it('runs first in the steps that build rooms and report-back', () => {
    // Purpose: fails if either step stops asking, or asks only after it has built its outbox.
    const step = (file: string) => readFileSync(`${SERVER}src/startup/steps/${file}`, 'utf8');
    const rooms = step('rooms.ts');
    const roomsBody = rooms.slice(rooms.indexOf('export async function wireRooms('));
    expect(roomsBody.indexOf("requireOutboxLeases('the rooms')")).toBeGreaterThan(0);
    expect(roomsBody.indexOf("requireOutboxLeases('the rooms')")).toBeLessThan(
      roomsBody.indexOf('createRoom')
    );
    const session = step('session-services.ts');
    const sessionBody = session.slice(
      session.indexOf('export async function wireSessionServices(')
    );
    expect(sessionBody.indexOf("requireOutboxLeases('report-back')")).toBeGreaterThan(0);
    expect(sessionBody.indexOf("requireOutboxLeases('report-back')")).toBeLessThan(
      sessionBody.indexOf('wireChatMessaging(')
    );
  });

  it('goes on once the run record’s leases are registered', () => {
    setOutboxLeases({} as OutboxLeases);
    expect(() => requireOutboxLeases('the rooms')).not.toThrow();
  });
});
