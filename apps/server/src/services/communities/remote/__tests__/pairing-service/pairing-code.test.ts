import { fake, token, remoteCommunityId, requests, directory, origin } from './fake-community.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { RemoteConnectionNotFoundError, RemoteConnectionStore } from '../../connection-store.js';
import { RemoteCommunityPairingService } from '../../pairing-service.js';
import { PinnedHttpError } from '../../pinned-origin.js';

const OWNER = 'code-owner';
const CODE = 'ABCD2345';
const link = `${origin}/c/${remoteCommunityId}`;
const newService = () => new RemoteCommunityPairingService(new RemoteConnectionStore(directory));
const sent = (path: string) => requests.filter((request) => request.path.endsWith(path));

/** A pairing its space approved, now waiting for the typed code. */
async function approvedPairing(service: RemoteCommunityPairingService) {
  const { connection } = await service.start(OWNER, link, 'Laptop');
  fake.approved = true;
  return connection.ref;
}

beforeEach(() => {
  fake.approved = false;
  fake.typedCode = CODE;
  fake.codeTriesLeft = 5;
  fake.featuresRefusal = undefined;
  requests.length = 0;
});

describe('finishing a pairing with a typed code', () => {
  // Purpose: the whole path, as typed by a person: lower case, a space and a dash. Fails if the
  // check trades anything by itself, or if the typed form is sent on as it is.
  it('waits for the code after approval, then connects with it', async () => {
    const service = newService();
    const ref = await approvedPairing(service);
    expect(sent('/pairings/start')[0].body).toMatchObject({ codeEntry: true });

    const waiting = await service.poll(ref, OWNER);
    expect(waiting).toMatchObject({
      status: 'code-required',
      codeTriesLeft: 5,
      connection: { ref, status: 'pending' },
    });
    expect(sent('/pairings/exchange')).toHaveLength(0);

    const done = await service.submitCode(ref, OWNER, ' abcd-2345 ');
    expect(done).toMatchObject({ status: 'connected', connection: { ref, status: 'connected' } });
    expect(sent('/pairings/exchange').map((request) => request.body.code)).toEqual([CODE]);
    expect(JSON.stringify(done)).not.toContain(token);
  });

  // Purpose: a wrong code keeps the connection waiting, also across a restart, and says how many
  // tries remain; the right one still works after it.
  it('counts wrong codes down and still takes the right one', async () => {
    const ref = await approvedPairing(newService());
    expect(await newService().submitCode(ref, OWNER, 'WRNG-2345')).toMatchObject({
      status: 'wrong-code',
      codeTriesLeft: 4,
      connection: { ref },
    });
    expect(await newService().submitCode(ref, OWNER, CODE)).toMatchObject({ status: 'connected' });
  });

  // Purpose: the last wrong code ends the request at the space, so the local copy goes too.
  it('removes the pending connection after the last wrong code', async () => {
    const service = newService();
    const ref = await approvedPairing(service);
    fake.codeTriesLeft = 1;
    expect(await service.submitCode(ref, OWNER, 'WRNG-2345')).toEqual({
      status: 'too-many-tries',
      connection: null,
    });
    await expect(service.status(ref, OWNER)).rejects.toBeInstanceOf(RemoteConnectionNotFoundError);
  });

  // Purpose: only the owner who started it may finish it.
  it('refuses another local owner before asking the space', async () => {
    const service = newService();
    const ref = await approvedPairing(service);
    await expect(service.submitCode(ref, 'someone-else', CODE)).rejects.toBeInstanceOf(
      RemoteConnectionNotFoundError
    );
    expect(sent('/pairings/exchange')).toHaveLength(0);
  });

  // Purpose: a space that does not offer codes gets the request it always got, and connects by
  // itself. Fails if the new field reaches an older space, which would refuse it.
  it('connects without a code where the space does not offer one', async () => {
    fake.typedCode = undefined;
    const service = newService();
    const ref = await approvedPairing(service);
    expect(sent('/pairings/start')[0].body).not.toHaveProperty('codeEntry');
    expect(await service.poll(ref, OWNER)).toMatchObject({ status: 'connected' });
  });

  // Purpose: a features read that fails says nothing about the space, so nothing is started.
  it('starts nothing when the space cannot say what it offers', async () => {
    fake.featuresRefusal = 503;
    await expect(newService().start(OWNER, link, 'Laptop')).rejects.toBeInstanceOf(PinnedHttpError);
    expect(sent('/pairings/start')).toHaveLength(0);
  });
});
