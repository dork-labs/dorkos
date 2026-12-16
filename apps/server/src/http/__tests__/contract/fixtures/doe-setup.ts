/** Exact empty model setup for this computer's owner. No credential metadata. */
export const EMPTY_DOE_SETUP = {
  path: '/api/runtimes/doe/inference',
  expect: {
    status: 200,
    body: { inference: null, hasKey: false, autoProtocol: null, profileIds: [] },
  },
};
