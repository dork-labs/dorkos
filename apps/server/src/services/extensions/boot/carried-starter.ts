/**
 * Hand the computer the starter reservation a chat moved to another account makes (spec
 * `computer-side-starts-alone` §5.8, C19): the new chat keeps who started the work it carries
 * on. Loaded by `../start-work.ts`, so any process with the service has it wired.
 *
 * @module services/extensions/boot/carried-starter
 */
import { CarriedStarterTaken, setCarriedStarterReserver } from '@dorkos/shared/turn-start-hooks';
import { getStartWorkService, StartWorkInputError } from '../start-work.js';

setCarriedStarterReserver((input) => {
  try {
    const claimed = getStartWorkService()?.reserveFromChat({ ...input, carry: true });
    return claimed?.ok ? claimed.reservation : null;
  } catch (err) {
    if (err instanceof StartWorkInputError) throw new CarriedStarterTaken(err.message);
    throw err;
  }
});
