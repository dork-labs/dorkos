/**
 * Importing this installs the real launch reads for each test of the file that
 * imports it (see {@link useRealComputerReads}): one line in a test file that is
 * already at its size limit.
 */
import { useRealComputerReads } from './computer-reads.fixture.js';

useRealComputerReads();
