import { Button, Label, Notice, Separator } from '@dork-labs/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, MessageCircle, Paperclip, RotateCcw, X } from 'lucide-react';
import {
  CommunityWireEntryRemoveResponseSchema,
  type CommunityWireEvent,
  type CommunityWireThreadSummary,
} from '@dorkos/shared/community-wire';
import { describeError, RequestError, request, tenantApiPath, upload } from '../api.js';
import {
  expectedTombstone,
  isRemovedEntry,
  removalAction,
  type RemovalViewer,
} from '../entry-removal.js';
import { threadReplies, threadSummaryBatches } from '../threads/thread-replies.js';
import type { Agent, Channel as ChannelType, Entry, Member } from '../types.js';
import { EntryCard } from './EntryCard.js';
import type { RemovalRequest } from './EntryRemoval.js';
import { useChannelChanges } from './channel-changes.js';
import { mergeEntries, replaceEntries } from './channel-entries.js';
import { PostingStanding } from '../moderation/PostingStanding.js';
import { createUploadReuse } from '../uploads/upload-reuse.js';

type Page = { entries: Entry[]; nextCursor: string | null };
type ErrorAction = 'reload' | 'retry-send' | 'remove-file' | null;
type MemberDirectoryPage = { members: Member[]; nextCursor: string | null };
type Post = { entry: Entry; cursor: string };
type ThreadSummaries = { threads: CommunityWireThreadSummary[] };
type Props = {
  communityId: string;
  channel: ChannelType;
  /** The signed-in member: whose messages are theirs, and what their role lets them remove. */
  me: Member;
  onChanged: () => void;
  /** Reload the signed-in member after the server refused a removal, in case their role changed. */
  onMemberStale: () => void;
  readOnly?: boolean;
  /** Read-only because the host holds the community, not because its owner archived it. */
  held?: boolean;
  /** When this community's history was imported; channels from before it say so at the top. */
  importedAt?: string | null;
};
/** Render channel history, live events, threads and composition. */
export function ChannelView({
  communityId,
  channel,
  me,
  onChanged,
  onMemberStale,
  readOnly = false,
  held = false,
  importedAt = null,
}: Props) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [thread, setThread] = useState<Entry | null>(null);
  const [replies, setReplies] = useState<Entry[]>([]);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [uploads] = useState(() => createUploadReuse(upload));
  const [rejectedFile, setRejectedFile] = useState<File | null>(null);
  const [errorAction, setErrorAction] = useState<ErrorAction>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Counts refused posts, so what holds a post is read again after each one, even a repeat.
  const [refusals, setRefusals] = useState(0);
  const [livePaused, setLivePaused] = useState(false);
  // Bumped to open the live stream again after the server refused it outright.
  const [streamAttempt, setStreamAttempt] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [readCursor, setReadCursor] = useState<string | null>(null);
  const [ownAgentIds, setOwnAgentIds] = useState<ReadonlySet<string>>(new Set());
  const [humanRoles, setHumanRoles] = useState<RemovalViewer['humanRoles']>(null);
  const [agentOwners, setAgentOwners] = useState<RemovalViewer['agentOwners']>(new Map());
  // Bumped after a refusal, so an admin's view of who holds which role is read again.
  const [rolesRevision, setRolesRevision] = useState(0);
  // The server's refusal of the latest removal, shown under its message until the next one.
  const [removalError, setRemovalError] = useState<{ entryId: string; message: string } | null>(
    null
  );
  // Files whose removal the server confirmed: a later refusal never brings them back on screen.
  const removedFiles = useRef(new Set<string>());
  const threadRef = useRef(thread);
  const applyChanges = useCallback((changed: ReadonlyMap<string, Entry>) => {
    setEntries((previous) => replaceEntries(previous, changed));
    setReplies((previous) => replaceEntries(previous, changed));
    setThread((current) => (current ? (changed.get(current.id) ?? current) : current));
  }, []);
  const {
    asChanged,
    begin: beginChanges,
    remember: rememberChange,
  } = useChannelChanges(channel.id, channel.joined, applyChanges);
  // Reply counts under thread roots: the server's latest count per root, and the replies this tab
  // has seen since (live, or sent from here). `threadReplies` adds the two without double counting.
  const [threadCounts, setThreadCounts] = useState<ReadonlyMap<string, CommunityWireThreadSummary>>(
    new Map()
  );
  const [seenReplies, setSeenReplies] = useState<ReadonlyMap<string, Entry>>(new Map());
  const replyLines = useMemo(
    () => threadReplies(threadCounts, seenReplies),
    [threadCounts, seenReplies]
  );
  const seeReplies = useCallback((incoming: Entry[]) => {
    const replies = incoming.filter((entry) => entry.parentEntryId);
    if (!replies.length) return;
    setSeenReplies((previous) => {
      const next = new Map(previous);
      for (const reply of replies) next.set(reply.id, reply);
      return next;
    });
  }, []);
  const countThreads = useCallback(
    async (roots: Entry[]) => {
      for (const batch of threadSummaryBatches(roots.map((entry) => entry.id))) {
        let body: ThreadSummaries;
        try {
          body = await request<ThreadSummaries>(
            `/api/v1/channels/${channel.id}/threads?roots=${batch.join(',')}`
          );
        } catch {
          // A server from before reply counts answers 404, and any other failure only leaves the
          // counts out; the thread itself still opens.
          return;
        }
        if (!body.threads.length) continue;
        setThreadCounts((previous) => {
          const next = new Map(previous);
          for (const summary of body.threads) next.set(summary.rootEntryId, summary);
          return next;
        });
      }
    },
    [channel.id]
  );
  const entriesRef = useRef<Entry[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const activeChannelId = useRef(channel.id);
  // A reload can overlap the initial request (or a retry). Only the newest
  // history page may set pagination state, while entries themselves always
  // merge: an SSE event is newer information than a slow HTTP response.
  const historyGeneration = useRef(0);
  const threadId = thread?.id;
  useEffect(() => {
    threadRef.current = thread;
  }, [thread]);
  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);
  useEffect(() => {
    activeChannelId.current = channel.id;
    return () => {
      if (activeChannelId.current === channel.id) activeChannelId.current = '';
    };
  }, [channel.id]);
  const load = useCallback(async () => {
    const generation = ++historyGeneration.current;
    const requestedChannelId = channel.id;
    setLoading(true);
    setError('');
    try {
      // Take the changes cursor before history, so a message removed between the two reads is
      // still replaced by the next poll.
      await beginChanges(requestedChannelId);
      const page = await request<Page>(`/api/v1/channels/${channel.id}/entries?limit=50`);
      if (
        generation !== historyGeneration.current ||
        activeChannelId.current !== requestedChannelId
      )
        return;
      setEntries((previous) => mergeEntries(previous, asChanged(page.entries)));
      setNextCursor(page.nextCursor);
      void countThreads(page.entries);
      // Keep a cursor advanced by SSE. Moving it backward would make the next
      // read receipt describe an earlier point than the one already rendered.
      setReadCursor((current) => current ?? page.entries.at(-1)?.cursor ?? null);
    } catch (cause) {
      if (activeChannelId.current !== requestedChannelId) return;
      setError(describeError(cause));
      setErrorAction('reload');
    } finally {
      if (activeChannelId.current === requestedChannelId) setLoading(false);
    }
  }, [channel.id, asChanged, beginChanges, countThreads]);
  useEffect(() => {
    if (channel.joined) void load();
    else setLoading(false);
  }, [load, channel.joined]);
  useEffect(() => {
    if (!channel.joined || readOnly) return;
    const source = new EventSource(tenantApiPath(`/api/v1/channels/${channel.id}/events`));
    const receive = (raw: MessageEvent) => {
      try {
        const event = JSON.parse(raw.data) as CommunityWireEvent;
        if (event.type === 'snapshot') {
          setLivePaused(false);
          setEntries((previous) =>
            mergeEntries(previous, asChanged(event.entries.filter((entry) => !entry.parentEntryId)))
          );
          seeReplies(event.entries);
          // A snapshot follows a reconnect: replies written while the stream was away may be
          // under roots it does not carry, so read the counts again for every root on screen.
          void countThreads(entriesRef.current);
          if (event.entries.length) setReadCursor(event.cursor);
        } else if (event.type === 'entry') {
          setLivePaused(false);
          setEntries((previous) =>
            event.entry.parentEntryId ? previous : mergeEntries(previous, asChanged([event.entry]))
          );
          setReplies((previous) =>
            threadRef.current && event.entry.threadRootEntryId === threadRef.current.id
              ? mergeEntries(previous, asChanged([event.entry]))
              : previous
          );
          seeReplies([event.entry]);
          setReadCursor(event.cursor);
          onChanged();
        } else if (event.type === 'closed' && event.reason === 'archived') {
          // The community (held or archived) or this channel became read-only. History stays;
          // refreshing the community shows why, and a release opens the stream again.
          source.close();
          onChanged();
        } else {
          setError('Your access to this channel has changed.');
          setErrorAction('reload');
          source.close();
          onChanged();
        }
      } catch {
        setError('The live feed sent an invalid update.');
        setErrorAction('reload');
      }
    };
    source.addEventListener('snapshot', receive);
    source.addEventListener('entry', receive);
    source.addEventListener('closed', receive);
    let retry: number | undefined;
    source.onerror = () => {
      // EventSource reconnects on its own. A later snapshot or entry clears
      // this transient status, so a recovered stream never leaves a stale
      // warning covering the composer.
      setLivePaused(true);
      if (source.readyState !== EventSource.CLOSED) return;
      // A refused open (a hold answers 423) is final for EventSource, which never retries it.
      // Refresh the community once so a hold shows as read-only, and try the stream once a
      // minute, never in a loop; the lifecycle refresh reopens it sooner when a hold ends.
      onChanged();
      retry = window.setTimeout(() => setStreamAttempt((attempt) => attempt + 1), 60_000);
    };
    return () => {
      source.close();
      window.clearTimeout(retry);
    };
  }, [
    channel.id,
    channel.joined,
    onChanged,
    readOnly,
    streamAttempt,
    asChanged,
    seeReplies,
    countThreads,
  ]);
  useEffect(() => {
    if (!threadId) return;
    let active = true;
    void request<Page>(`/api/v1/channels/${channel.id}/entries?thread=${threadId}&limit=100`)
      .then((page) => {
        if (active) setReplies(asChanged(page.entries.filter((entry) => entry.id !== threadId)));
      })
      .catch((cause: unknown) => {
        if (active) setError(describeError(cause));
      });
    return () => {
      active = false;
    };
  }, [threadId, channel.id, asChanged]);
  useEffect(() => {
    if (!readCursor || !channel.joined) return;
    const timer = window.setTimeout(() => {
      void request(`/api/v1/channels/${channel.id}/read-cursor`, 'PUT', { cursor: readCursor })
        .then(onChanged)
        .catch(() => {});
    }, 450);
    return () => window.clearTimeout(timer);
  }, [readCursor, channel.id, channel.joined, onChanged]);
  // Your agents' messages are yours to delete. A listing failure only hides that Delete; the
  // server still decides every removal.
  useEffect(() => {
    let active = true;
    void request<{ agents: Agent[] }>('/api/v1/agents')
      .then((body) => {
        if (active) setOwnAgentIds(new Set(body.agents.map((agent) => agent.memberId)));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [me.memberId]);
  // An admin's Remove depends on who is the owner or an active admin (the community's member
  // directory, which an admin may read) and whose agent is whose (the channel's roster). Until
  // the directory loads, an admin is offered nothing on other people's messages.
  useEffect(() => {
    if (me.role !== 'admin') return;
    let active = true;
    void (async () => {
      const roles = new Map<string, NonNullable<Member['role']>>();
      let cursor: string | null = null;
      do {
        const page: MemberDirectoryPage = await request<MemberDirectoryPage>(
          `/api/v1/members?limit=100${cursor ? `&cursor=${cursor}` : ''}`
        );
        for (const member of page.members) if (member.role) roles.set(member.memberId, member.role);
        cursor = page.nextCursor;
      } while (cursor && active);
      if (active) setHumanRoles(roles);
    })().catch(() => {
      if (active) setHumanRoles(null);
    });
    if (channel.joined)
      void request<{ members: Member[] }>(`/api/v1/channels/${channel.id}/members`)
        .then((body) => {
          if (!active) return;
          setAgentOwners(
            new Map(
              body.members.flatMap((member) =>
                member.kind === 'agent' && member.ownerMemberId
                  ? [[member.memberId, member.ownerMemberId] as const]
                  : []
              )
            )
          );
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [channel.id, channel.joined, me.role, rolesRevision]);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [entries.length]);
  async function older() {
    if (!nextCursor) return;
    try {
      const page = await request<Page>(
        `/api/v1/channels/${channel.id}/entries?limit=50&cursor=${encodeURIComponent(nextCursor)}`
      );
      setEntries((previous) => mergeEntries(asChanged(page.entries), previous));
      setNextCursor(page.nextCursor);
      void countThreads(page.entries);
    } catch (cause) {
      setError(describeError(cause));
      setErrorAction('reload');
    }
  }
  /**
   * Change one message everywhere it shows (the channel, the thread, its root) from its state
   * there now, so two removals in flight never undo each other's view.
   */
  function updateEntry(id: string, change: (current: Entry) => Entry) {
    const swap = (list: Entry[]) =>
      list.some((entry) => entry.id === id)
        ? list.map((entry) => (entry.id === id ? change(entry) : entry))
        : list;
    setEntries(swap);
    setReplies(swap);
    setThread((current) => (current?.id === id ? change(current) : current));
  }
  const replaceEntry = (next: Entry) => updateEntry(next.id, () => next);
  /**
   * Delete or remove a message or one of its files. The change shows at once; the server's answer
   * then replaces it. A refusal puts back only what this removal took, with the server's sentence
   * under the message.
   */
  async function remove(entry: Entry, { target, action }: RemovalRequest) {
    setRemovalError(null);
    if (target.kind === 'message') replaceEntry(expectedTombstone(entry, action));
    else
      updateEntry(entry.id, (current) => ({
        ...current,
        attachments: current.attachments.filter((file) => file.id !== target.attachment.id),
      }));
    try {
      const body = await request<unknown>(
        target.kind === 'message'
          ? `/api/v1/entries/${entry.id}`
          : `/api/v1/attachments/${target.attachment.id}`,
        'DELETE'
      );
      // No body: the server removed it and has nothing more to show than what is on screen.
      if (target.kind === 'file') removedFiles.current.add(target.attachment.id);
      if (body !== undefined) {
        const confirmed = CommunityWireEntryRemoveResponseSchema.parse(body).entry;
        // A slower history or stream read from before this removal must not bring it back.
        rememberChange(confirmed);
        replaceEntry(confirmed);
      }
    } catch (cause) {
      const kept = (file: Entry['attachments'][number]) => !removedFiles.current.has(file.id);
      // A rollback puts back only what this removal took, and never what the tab has since
      // learned was changed by someone else (the redaction feed's version wins).
      if (target.kind === 'message')
        replaceEntry(asChanged([{ ...entry, attachments: entry.attachments.filter(kept) }])[0]);
      else
        updateEntry(entry.id, (current) =>
          isRemovedEntry(current)
            ? current
            : asChanged([
                {
                  ...current,
                  // Only this file comes back, in its place among the files still there.
                  attachments: entry.attachments.filter(
                    (file) =>
                      file.id === target.attachment.id ||
                      current.attachments.some((shown) => shown.id === file.id)
                  ),
                },
              ])[0]
        );
      setRemovalError({ entryId: entry.id, message: describeError(cause) });
      if (cause instanceof RequestError && cause.status === 403) {
        setRolesRevision((revision) => revision + 1);
        onMemberStale();
      }
    }
  }
  const viewer: RemovalViewer = {
    memberId: me.memberId,
    role: me.role,
    ownAgentIds,
    humanRoles,
    agentOwners,
  };
  const controlsFor = (entry: Entry) => ({
    action: removalAction(entry, viewer),
    onRemove: (target: Entry, removal: RemovalRequest) => void remove(target, removal),
    error: removalError?.entryId === entry.id ? removalError.message : undefined,
  });
  async function submit() {
    if (!text.trim() && files.length === 0) return;
    setBusy(true);
    setError('');
    const key = pendingKey ?? crypto.randomUUID();
    setPendingKey(key);
    let uploadingFile: File | null = null;
    try {
      const attachmentIds: string[] = [];
      for (const file of files) {
        uploadingFile = file;
        attachmentIds.push(await uploads.attach(channel.id, file, setProgress, !!pendingKey));
      }
      const body = {
        text: text.trim() || 'Shared a file',
        parentEntryId: thread?.id,
        idempotencyKey: key,
        attachmentIds,
      };
      const posted = await request<Post>(`/api/v1/channels/${channel.id}/entries`, 'POST', body);
      if (thread) {
        setReplies((previous) => mergeEntries(previous, [posted.entry]));
        seeReplies([posted.entry]);
      } else setEntries((previous) => mergeEntries(previous, [posted.entry]));
      uploads.forget(files);
      setText('');
      setFiles([]);
      setPendingKey(null);
      setProgress(null);
      setRejectedFile(null);
      setErrorAction(null);
      onChanged();
    } catch (cause) {
      setError(describeError(cause));
      setRefusals((count) => count + 1);
      setProgress(null);
      if (
        cause instanceof RequestError &&
        (cause.status === 413 || cause.status === 415) &&
        uploadingFile
      ) {
        setRejectedFile(uploadingFile);
        setErrorAction('remove-file');
      } else if (
        cause instanceof RequestError &&
        (cause.status === 0 || cause.status === 429 || cause.status === 503)
      )
        setErrorAction('retry-send');
      else setErrorAction(null);
    } finally {
      setBusy(false);
    }
  }
  async function join() {
    try {
      await request(`/api/v1/channels/${channel.id}/join`, 'POST', {});
      onChanged();
    } catch (cause) {
      setError(describeError(cause));
      setErrorAction('reload');
    }
  }
  function chooseFiles(list: FileList | null) {
    if (!list) return;
    const selected = Array.from(list);
    if (selected.length + files.length > 4) {
      setError('Add up to four files to one message.');
      setErrorAction(null);
      return;
    }
    if (selected.some((file) => file.size > 10 * 1024 * 1024)) {
      setError('Each file must be 10 MB or smaller.');
      setErrorAction(null);
      return;
    }
    setFiles((previous) => [...previous, ...selected]);
    setPendingKey(null);
    setRejectedFile(null);
    setErrorAction(null);
  }
  if (!channel.joined)
    return (
      <div className="settings">
        <div className="panel p-8">
          <p className="eyebrow">Public channel</p>
          <h2>#{channel.name}</h2>
          <p className="muted">
            {channel.description ?? 'Join to read and take part in this channel.'}
          </p>
          {readOnly ? (
            <Notice tone="info" className="mb-0">
              {held ? 'While this space is on hold, history' : 'Archived history'} is available only
              for channels you joined.
            </Notice>
          ) : (
            <Button variant="primary" onClick={() => void join()}>
              Join channel <ArrowUp size={16} />
            </Button>
          )}
          {error && (
            <Notice tone="error" className="mt-4" role="alert">
              {error}
            </Notice>
          )}
        </div>
      </div>
    );
  return (
    <div className={`channel-view ${thread ? 'thread-open' : ''}`}>
      <div ref={listRef} className="message-list" aria-live="polite">
        {loading ? (
          <p className="muted" role="status">
            Loading messages…
          </p>
        ) : (
          <>
            {nextCursor && (
              <div className="text-center">
                <Button variant="secondary" onClick={() => void older()}>
                  Load older messages
                </Button>
              </div>
            )}
            {!nextCursor && importedAt && channel.createdAt <= importedAt && (
              <p className="small muted text-center" role="note">
                History imported from another server on {new Date(importedAt).toLocaleDateString()}.
              </p>
            )}
            {entries.length === 0 && (
              <div className="pt-12 text-center">
                <MessageCircle size={30} className="mx-auto mb-3 text-[var(--accent)]" />
                <h3>A quiet start.</h3>
                <p className="muted">Say hello to get things started.</p>
              </div>
            )}
            {entries.map((entry) => (
              <EntryCard
                key={entry.id}
                communityId={communityId}
                entry={entry}
                controls={controlsFor(entry)}
                onThread={setThread}
                threadReadOnly={readOnly}
                replies={replyLines.get(entry.id)}
              />
            ))}
          </>
        )}
        {(error || (livePaused && !readOnly)) && (
          <Notice role="alert" tone="error" className="row mt-3">
            {error || 'Live updates paused. Reconnecting…'}
            {errorAction === 'remove-file' && rejectedFile ? (
              <>
                <span className="small">
                  Remove the rejected file, then choose a supported file.
                </span>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setFiles((previous) => previous.filter((file) => file !== rejectedFile));
                    setRejectedFile(null);
                    setPendingKey(null);
                    setError('');
                    setErrorAction(null);
                  }}
                >
                  Remove rejected file
                </Button>
              </>
            ) : errorAction === 'retry-send' ? (
              <Button variant="secondary" onClick={() => void submit()}>
                <RotateCcw size={14} /> Retry sending
              </Button>
            ) : errorAction === 'reload' ? (
              <Button variant="secondary" onClick={() => void load()}>
                <RotateCcw size={14} /> Retry
              </Button>
            ) : null}
          </Notice>
        )}
      </div>
      {readOnly ? (
        <div className="composer" role="status">
          <p className="mb-0">
            {held
              ? 'This space is on hold by its server admin, so no one can post.'
              : 'Archived history is read-only. Restore the space to post again.'}
          </p>
        </div>
      ) : (
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <PostingStanding
            channelId={channel.id}
            exempt={me.role !== 'member'}
            revision={refusals}
          />
          <Label htmlFor="message" className="sr-only">
            Message #{channel.name}
          </Label>
          <textarea
            id="message"
            placeholder={channel.archived ? 'This channel is archived' : `Message #${channel.name}`}
            disabled={channel.archived || busy}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              if (pendingKey) setPendingKey(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          {files.length > 0 && (
            <div className="row mt-2">
              {files.map((file, index) => (
                <span key={`${file.name}:${index}`} className="badge">
                  {file.name}{' '}
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => {
                      setFiles((old) => old.filter((_, i) => i !== index));
                      if (file === rejectedFile) {
                        setRejectedFile(null);
                        setErrorAction(null);
                      }
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          {progress !== null && (
            <p role="status" className="small muted">
              Uploading {progress}%
            </p>
          )}
          <div className="composer-foot">
            <Button asChild variant="secondary">
              <label aria-label="Add files">
                <Paperclip size={17} /> Attach
                <input
                  type="file"
                  multiple
                  className="sr-only"
                  disabled={busy || channel.archived}
                  onChange={(event) => {
                    chooseFiles(event.target.files);
                    event.target.value = '';
                  }}
                />
              </label>
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || channel.archived || (!text.trim() && !files.length)}
            >
              {busy ? 'Sending…' : 'Send'}
              <ArrowUp size={17} />
            </Button>
          </div>
        </form>
      )}
      {thread && (
        <>
          <button
            className="thread-scrim"
            aria-label="Close thread"
            onClick={() => setThread(null)}
          />
          <aside className="drawer" aria-label="Thread">
            <div className="drawer-head row">
              <Button variant="ghost" onClick={() => setThread(null)} aria-label="Close thread">
                <ArrowLeft size={18} />
              </Button>
              <strong>Thread</strong>
              <Button
                variant="ghost"
                className="ml-auto"
                onClick={() => setThread(null)}
                aria-label="Close thread"
              >
                <X size={18} />
              </Button>
            </div>
            <div className="drawer-content">
              <EntryCard communityId={communityId} entry={thread} controls={controlsFor(thread)} />
              <Separator className="my-4" />
              {replies.map((entry) => (
                <EntryCard
                  key={entry.id}
                  communityId={communityId}
                  entry={entry}
                  controls={controlsFor(entry)}
                />
              ))}
              {replies.length === 0 && <p className="muted small">No replies yet.</p>}
            </div>
            {readOnly ? (
              <div className="composer" role="status">
                <p className="mb-0">
                  {held
                    ? 'Threads are read-only while on hold.'
                    : 'Archived threads are read-only.'}
                </p>
              </div>
            ) : (
              <form
                className="composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <Label htmlFor="reply" className="sr-only">
                  Reply in thread
                </Label>
                <textarea
                  id="reply"
                  placeholder="Reply in thread"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  disabled={busy || channel.archived}
                />
                <div className="composer-foot">
                  <span className="small muted">Replies stay in this thread.</span>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={busy || !text.trim() || channel.archived}
                  >
                    Reply <ArrowUp size={16} />
                  </Button>
                </div>
              </form>
            )}
          </aside>
        </>
      )}
    </div>
  );
}
