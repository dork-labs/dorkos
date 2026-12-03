type OwnerRole = 'main' | 'scope';

/** Connect one disposable owner to the independent loopback observer. */
export function openFixtureOwner(
  port: number,
  endpointId: string,
  role: OwnerRole,
  signal: AbortSignal
): {
  ready: Promise<boolean>;
  closed: Promise<void>;
  scopeConnected: Promise<void>;
  scopeEnded: Promise<void>;
  close(): Promise<void>;
};

/** Start the independent fixture observer. */
export function startFixtureObserver(
  report: (fact: {
    kind: 'connected' | 'closed';
    role: OwnerRole;
    endpointId: string;
    pid: number;
    parentPid: number;
  }) => void
): Promise<{ port: number; close(): Promise<void> }>;
