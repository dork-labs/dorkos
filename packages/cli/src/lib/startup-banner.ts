/**
 * The banner `dorkos` prints once its server is listening: the logo, the
 * version, and the addresses the app answers on.
 *
 * @module lib/startup-banner
 */
import { networkInterfaces } from 'os';
import { link } from '../terminal-link.js';

const LOGO = [
  '  ██████╗  ██████╗ ██████╗ ██╗  ██╗',
  '  ██╔══██╗██╔═══██╗██╔══██╗██║ ██╔╝',
  '  ██║  ██║██║   ██║██████╔╝█████╔╝ ',
  '  ██║  ██║██║   ██║██╔══██╗██╔═██╗ ',
  '  ██████╔╝╚██████╔╝██║  ██║██║  ██╗',
  '  ╚═════╝  ╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═╝',
].join('\n');

/** The first non-internal IPv4 address, as a URL on `port`, or null. */
function networkUrl(port: string): string | null {
  for (const nets of Object.values(networkInterfaces())) {
    for (const net of nets ?? []) {
      if (net.family === 'IPv4' && !net.internal) return `http://${net.address}:${port}`;
    }
  }
  return null;
}

/**
 * Print the startup banner.
 *
 * @param version - This CLI's version.
 * @param localUrl - The address on this computer.
 * @param port - The port, for the network address.
 */
export function printStartupBanner(version: string, localUrl: string, port: string): void {
  console.log(`\n\x1b[35m${LOGO}\x1b[0m\n`);
  console.log(`  DorkOS v${version}`);
  console.log(`  Local:   ${link(localUrl, localUrl)}`);
  const network = networkUrl(port);
  if (network) console.log(`  Network: ${link(network, network)}`);
  console.log('');
}
