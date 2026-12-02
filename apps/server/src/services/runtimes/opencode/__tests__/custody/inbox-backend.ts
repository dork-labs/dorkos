/** The test broker exchanges only these fixed metadata records. */
export type InboxRecordKind = 'request' | 'cancel' | 'reply';

/** Requests and cancellations come from a separately admitted worker. */
export type WorkerRecordKind = Exclude<InboxRecordKind, 'reply'>;

type RecordWriter<Kind extends InboxRecordKind> = (
  kind: Kind,
  id: string,
  bytes: Uint8Array,
  signal: AbortSignal
) => Promise<boolean>;

/** A worker's metadata handle, independent of the main and scope channels. */
export interface WorkerInbox {
  write: RecordWriter<WorkerRecordKind>;
  readReply(id: string): Promise<Uint8Array | undefined>;
  close(): Promise<void>;
}

/** The run main's ownership of one verified generation directory. */
export interface MainInbox {
  readonly path: string;
  write: RecordWriter<'reply'>;
  replaceReadyReply(
    id: string,
    expected: Uint8Array,
    bytes: Uint8Array,
    signal: AbortSignal
  ): Promise<boolean>;
  removeReply(id: string): Promise<void>;
  take(
    limit: number,
    receive: (kind: WorkerRecordKind, id: string, bytes: Uint8Array) => void
  ): Promise<void>;
  remove(deadline: number): Promise<void>;
  close(): Promise<void>;
}

/** Each participant opens its own handle using its locally prepared backend. */
export interface CustodyInboxes {
  create(parent: string): Promise<MainInbox>;
  open(path: string): Promise<WorkerInbox>;
}

const NAME = /^(request|cancel|reply)-([a-f0-9]{32})\.json$/;

/** Parse one protocol leaf from a directory listing before using it as a record. */
export function parseInboxRecord(name: string): { kind: InboxRecordKind; id: string } | undefined {
  const match = NAME.exec(name);
  const kind = match?.[1];
  const id = match?.[2];
  if (id && (kind === 'request' || kind === 'cancel' || kind === 'reply')) return { kind, id };
}

/** Form a protocol leaf without accepting separators or a different record kind. */
export function inboxFilename(kind: InboxRecordKind, id: string): string {
  const name = `${kind}-${id}.json`;
  if (!NAME.test(name)) throw new Error('Invalid custody metadata filename');
  return name;
}
