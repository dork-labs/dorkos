/**
 * @vitest-environment node
 *
 * A computer linked with `ssh-forward` completes a handshake with a Mac and no
 * hosted service call (spec `space-computer-contract` §16, W6's harness row),
 * end to end on loopback: the Mac home's pipe listener, the far computer's
 * link over the pipe, its pin, and its real dialer over a real WebSocket,
 * proved against the Mac's real key. The far computer is an agent computer
 * with no owner of its own, so it dials on its own fact (Security's C1): the
 * gate never reads the experiment, Remote Access or the owner check, and its
 * `canExpose()` stays false, so its tunnel, a non-loopback bind and the network
 * still refuse. Also G4 (the bearer is checked before anything) and M3 (the
 * experiment turned off ends the live connection).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { RELAY_MAC_DIAL_PATH } from '@dorkos/shared/wire/link';
import { env } from '../../../../env.js';
import { watchRemoteComputersSwitch } from '../../../../startup/mac-home/mac-home.js';
import type { ConfigChangeListener } from '../../config-manager.js';
import { checkBindAllowed, canExpose } from '../../auth/exposure-guard.js';
import { configManager, initConfigManager } from '../../config-manager.js';
import { LanAccess } from '../../lan-access/lan-access.js';
import type { ManagedIngress } from '../../remote/managed-ingress.js';
import { TunnelManager } from '../../tunnel-manager.js';
import {
  closeAllComputerConnections,
  computerConnection,
  setRemoteComputersExperiment,
} from '../../hub-relay/index.js';
import { RelayDialer } from '../../session-relay/relay-dialer.js';
import { relayDialGate } from '../../session-relay/dialer/relay-dial-gate.js';
import type { RelayRequestServer } from '../../session-relay/dialer/relay-dialer-types.js';
import { connectRelaySocket } from '../../session-relay/dialer/relay-socket.js';
import { linkAgentComputer } from '../../session-relay/index.js';
import { computerSigningKey, readRelayPin } from '../../session-relay/pin-store.js';
import { setMacHome } from '../index.js';
import {
  cleanUp,
  farComputer,
  freePort,
  macHomeRig,
  upgradeStatus,
  type MacHomeRig,
} from './mac-home-rig.js';

/** A managed ingress that records an open and otherwise does nothing. */
function stubIngress(opened: string[]): ManagedIngress {
  return {
    open: async () => {
      opened.push('open');
      return 'http://127.0.0.1:1';
    },
    setHosts: () => undefined,
    setEdgeProof: () => undefined,
    dropPreviousEdgeProof: () => undefined,
    beginDrain: () => undefined,
    draining: false,
    inFlight: 0,
    close: async () => ({ deadlineHit: false, usedLocalDeadline: false }),
    dropConnections: () => undefined,
  } as unknown as ManagedIngress;
}

let rig: MacHomeRig;
let dialer: RelayDialer | null = null;
afterEach(async () => {
  dialer?.close();
  dialer = null;
  closeAllComputerConnections();
  setMacHome(null);
  setRemoteComputersExperiment(() => false);
  env.DORKOS_SERVER_ROLE = 'computer';
  vi.restoreAllMocks();
  await rig?.close();
  cleanUp();
});

/** A request server that serves nothing: the handshake is what is under test. */
const NOTHING: RelayRequestServer = {
  features: () => [],
  handle: () => undefined,
  closeAll: () => undefined,
  endStream: () => false,
};

/** A reader the agent computer's gate must never call. */
const never = (name: string) => () => {
  throw new Error(`the gate read ${name}`);
};

/** The far agent computer's dialer, on the one gate, with no owner, experiment or Remote Access. */
function farDialer(farHome: string): RelayDialer {
  const gate = () =>
    relayDialGate({
      readPin: () => readRelayPin(farHome),
      serverRole: () => 'agent-computer',
      experimentOn: never('the experiment'),
      remoteAccessOn: never('Remote Access'),
      exposureAllowed: never('the owner check'),
    });
  return new RelayDialer({
    readPin: () => gate().pin,
    ownerExists: () => gate().ownerOk,
    computerKey: () => computerSigningKey(farHome),
    appVersion: '0.0.0-test',
    server: NOTHING,
    connect: connectRelaySocket,
  });
}

/** Wait until a condition holds, polling the real event loop. */
async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Link a far computer through an SSH pipe and dial its home. */
async function linkedAndDialling(far = farComputer()) {
  rig = await macHomeRig();
  setMacHome(rig.home);
  setRemoteComputersExperiment(() => rig.switches.experiment);
  const pipe = await rig.sshPipe('forward-a');
  const code = rig.mint('forward-a', far.key);
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  const linked = await linkAgentComputer(
    { code, homeOrigin: pipe.origin, via: 'ssh-forward', homeKey: rig.home.homeKey()! },
    'Build box',
    { dorkHome: far.dorkHome }
  );
  if (!linked.ok) throw new Error(`not linked: ${linked.reason}`);
  dialer = farDialer(far.dorkHome);
  dialer.keepUp();
  await until(() => dialer!.connected && computerConnection(linked.pin.computerId) !== null);
  return { pipe, far, pin: linked.pin, fetchSpy };
}

describe('an SSH-forward computer and its Mac home, with no hosted service', () => {
  it('links over the pipe and proves a handshake, every request to this machine’s loopback', async () => {
    const { pin, fetchSpy, pipe } = await linkedAndDialling();
    expect(pin).toMatchObject({
      role: 'agent-computer',
      linkedVia: 'ssh-forward',
      dialPath: RELAY_MAC_DIAL_PATH,
      hubOrigin: pipe.origin,
      hubKey: rig.home.homeKey(),
    });
    expect(dialer!.connected).toBe(true);
    for (const [input] of fetchSpy.mock.calls) {
      expect(new URL(String(input instanceof Request ? input.url : input)).hostname).toBe(
        '127.0.0.1'
      );
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('dials with no owner of its own, and its own ways in still refuse (C1)', async () => {
    // The agent computer's own settings: Remote Access off, the experiment absent.
    const far = farComputer();
    initConfigManager(far.dorkHome);
    configManager.set('remoteAccess', { enabled: false });
    const configFile = path.join(far.dorkHome, 'config.json');
    const before = fs.readFileSync(configFile);
    await linkedAndDialling(far);
    expect(dialer!.connected).toBe(true);

    // On the agent computer itself, with the dial open.
    env.DORKOS_SERVER_ROLE = 'agent-computer';
    expect(canExpose()).toBe(false);
    expect(
      checkBindAllowed({ host: '0.0.0.0', exposureAllowed: canExpose(), allowInsecureBind: false })
        .allowed
    ).toBe(false);
    // Its tunnel: managed remote access refuses on the real exposure check.
    const ingressOpened: string[] = [];
    const tunnel = new TunnelManager();
    tunnel.attachManagedIngress(stubIngress(ingressOpened));
    await expect(
      tunnel.startManaged({
        value: 'made-up-credential',
        hosts: ['box.example.test'],
        edgeProof: { header: 'x-dorkos-edge', secret: 's'.repeat(48) },
        generation: 1,
      })
    ).resolves.toMatchObject({ ok: false, reason: 'exposure_not_allowed' });
    expect(ingressOpened).toEqual([]);
    // Its network: the switch, even set on, is turned off and nothing listens.
    const networkWrites: boolean[] = [];
    const network = new LanAccess({
      readSetting: () => networkWrites.at(-1) ?? true,
      writeSetting: (enabled) => networkWrites.push(enabled),
      canExpose,
      setByEnvironment: () => null,
      readLocalName: async () => null,
      readAddresses: () => [],
      onSettingsChange: () => () => undefined,
      secureCookies: false,
      bindHost: '127.0.0.1',
      isLocalPeer: () => true,
      platform: 'darwin',
    });
    const port = await freePort();
    const status = await network.attach({ port, createServer: () => http.createServer() });
    expect(networkWrites).toEqual([false]);
    expect(status.listening).toBe(false);
    await network.close();
    // Nothing the link or the dial did wrote the agent computer's settings.
    expect(fs.readFileSync(configFile).equals(before)).toBe(true);
    expect(dialer!.connected).toBe(true);
  });

  it('ends the live connection when the experiment is turned off, and refuses the next dial (M3)', async () => {
    const { pipe } = await linkedAndDialling();
    const listeners: ConfigChangeListener[] = [];
    watchRemoteComputersSwitch(
      (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
      () => rig.switches.experiment
    );
    rig.switches.experiment = false;
    for (const listener of listeners) {
      listener({ sections: ['remoteComputers'], paths: ['remoteComputers.enabled'] });
    }
    await until(() => !dialer!.connected);
    expect(
      await upgradeStatus(pipe.port, {
        path: RELAY_MAC_DIAL_PATH,
        host: pipe.host,
        headers: { authorization: `Bearer ${'a'.repeat(43)}` },
      })
    ).toBe(404);
  });

  it('checks the relay credential before anything else (G4)', async () => {
    const { pipe } = await linkedAndDialling();
    const dial = (headers: Record<string, string>) =>
      upgradeStatus(pipe.port, { path: RELAY_MAC_DIAL_PATH, host: pipe.host, headers });
    expect(await dial({})).toBe(401);
    expect(await dial({ authorization: 'Bearer short' })).toBe(401);
    expect(await dial({ authorization: `Bearer ${'b'.repeat(43)}` })).toBe(401);
    expect(await dial({ origin: `http://${pipe.host}` })).toBe(403);
  });

  it('serves a computer only through the pipe it linked through', async () => {
    const { pin } = await linkedAndDialling();
    const other = await rig.sshPipe('forward-b');
    const status = await upgradeStatus(other.port, {
      path: RELAY_MAC_DIAL_PATH,
      host: other.host,
      headers: { authorization: `Bearer ${pin.relaySecret}` },
    });
    expect(status).toBe(401);
  });
});
