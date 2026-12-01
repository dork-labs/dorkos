/**
 * Fill the computer-owner slot for a test file, as boot does (spec `member-checks`
 * §9.1, G10). The slot fails closed: unwired, nobody owns this computer, so every
 * local browser route refuses the owner. Imported for its side effect after the
 * file's own `vi.mock`s (which vitest hoists), so a mocked owner read is the one
 * the check reads. A shared fixture imports it where it already builds the world
 * (`routes/__tests__/test-owner.ts`, `startup/__tests__/wire-person-gate.ts`).
 *
 * @module __tests__/wire-computer-owner
 */
import { wireComputerOwner } from '../startup/steps/computer-owner.js';

wireComputerOwner();
