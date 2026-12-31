/** The frame (or the sentence that replaces it) for the browser view's current navigation. */
import { useEffect, useState } from 'react';
import { FileX, Lock, WifiOff } from 'lucide-react';
import { EmptyState } from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import type { ResolveError, ResolvedFrame } from '../model/use-resolved-frame';
import type { classifyBrowserTarget } from '../lib/browser-url';

/**
 * How long a frame may sit without firing `load` before the browser says so.
 *
 * Ten seconds is past every healthy first paint (a cold Vite start is a second
 * or two) and short of the patience of someone staring at a white rectangle. The
 * frame stays mounted underneath: this is a message, not a giving-up.
 */
const FRAME_LOAD_TIMEOUT_MS = 10_000;

interface BrowserBodyProps {
  target: ReturnType<typeof classifyBrowserTarget>;
  /** What the resolve cascade settled on, or `null` while it is still deciding. */
  resolved: ResolvedFrame | null;
  /**
   * The `src` the frame is actually given: the resolved source, carrying the
   * page channel's boot nonce for a served document.
   */
  frameSource: string | null;
  resolveError: ResolveError | null;
  reloadNonce: number;
  /** Resources the current document failed to load, as the DevTools bridge counted them. */
  resourceErrorCount: number;
  title: string;
  onOpenExternally: () => void;
  onReload: () => void;
  /** Ref attached to the rendered iframe so the DevTools bridge can identify it. */
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  /** Every document the frame loads, including ones the page navigates to itself. */
  onFrameLoad: (frame: HTMLIFrameElement) => void;
}

/**
 * One plain sentence for each way a preview can fail to appear, and a next step
 * in every one of them. Every branch here is a failure DorkOS can actually
 * detect — a blank frame is what this whole component exists to avoid, so
 * nothing is guessed and nothing is silent.
 *
 * @param error - What the resolve cascade concluded.
 * @param target - The classified target, so a message can name the address the
 *   user typed rather than a normalized one they never wrote.
 * @param title - The document's title, which names a missing room page.
 * @returns The sentence to show.
 */
function explainResolveError(
  error: ResolveError,
  target: ReturnType<typeof classifyBrowserTarget>,
  title: string
): string {
  switch (error.kind) {
    case 'no-session':
      return 'Open a chat to preview local files.';
    case 'unsupported':
      return 'Local previews aren’t available in this environment.';
    case 'failed':
      return 'Couldn’t load this preview. Reload, or open the app in your browser.';
    case 'file-gone':
      // A page an agent put on a room's canvas, whose copy is no longer there.
      return `${title || 'This page'} isn’t in the room’s files. Ask whoever shared it to share it again.`;
    case 'unreachable':
      return 'Couldn’t open this page. Check your network, then reload.';
    case 'private-page':
      return 'This page is private. Only its owner can see it here.';
    case 'page-gone':
      return 'This page’s files aren’t here.';
    case 'tunnel':
      return 'Dev server previews don’t work remotely. Open DorkOS on the computer running it.';
    case 'no-port':
      return 'All preview ports are in use. Close a preview, then reload.';
    case 'origin-unreachable':
      // DorkOS can see the dev server; this browser cannot reach the port
      // DorkOS opened for it. Almost always a forwarded port that was not
      // forwarded wide enough — so the fix named is the one that always works.
      return `This view can’t reach port ${error.listenPort} on ${error.host}. Open DorkOS on the computer running it.`;
    case 'no-upstream': {
      // Named the way the user typed it: someone who entered `127.0.0.1:5399`
      // and is told about `localhost` doubts the message instead of the port.
      const where = target.mode === 'proxy' ? `${target.hostname}:${target.port}` : 'that address';
      return `Nothing is listening on ${where}. Start the dev server, then reload.`;
    }
  }
}

/** The frame (or a message) for the current navigation state. */
export function BrowserBody({
  target,
  resolved,
  frameSource,
  resolveError,
  reloadNonce,
  resourceErrorCount,
  title,
  onOpenExternally,
  onReload,
  iframeRef,
  onFrameLoad,
}: BrowserBodyProps) {
  if (target.mode === 'blocked') {
    return <BrowserMessage>This address is blocked for safety.</BrowserMessage>;
  }
  // A new empty page is nothing to frame, so nothing is.
  if (target.mode === 'blank') return <div data-slot="blank-page" className="flex-1" />;
  if (resolveError?.kind === 'file-gone' || resolveError?.kind === 'unreachable') {
    return (
      <RoomPageProblem
        kind={resolveError.kind}
        title={title}
        onReload={onReload}
        onOpenExternally={onOpenExternally}
      />
    );
  }
  if (resolveError?.kind === 'private-page' || resolveError?.kind === 'page-gone') {
    return <OwnPageProblem kind={resolveError.kind} />;
  }
  if (resolveError !== null) {
    return (
      <BrowserMessage>
        <p>{explainResolveError(resolveError, target, title)}</p>
        {resolveError.kind !== 'no-session' && resolveError.kind !== 'unsupported' && (
          <button type="button" onClick={onReload} className="text-foreground mt-3 hover:underline">
            Reload
          </button>
        )}
      </BrowserMessage>
    );
  }
  if (resolved === null || frameSource === null) {
    return <OpeningLine title={title} />;
  }

  const external = target.mode === 'external';

  return (
    <PreviewFrame
      // One mount per document the frame loads: reload re-mints the src, and a
      // reload of the SAME src still bumps the nonce. Remounting is also what
      // resets "has it loaded yet" and "is it past its deadline" — a page's
      // loading state belongs to that page and nothing else. Keyed on the
      // source the frame really gets, boot nonce included, so a new nonce is
      // always a fresh element and a fresh document.
      key={`${frameSource}:${reloadNonce}`}
      src={frameSource}
      sandbox={resolved.sandbox}
      title={title}
      iframeRef={iframeRef}
      onFrameLoad={onFrameLoad}
      // An external site's slowness is the site's, and its escape hatch is
      // already below the frame; the deadline is for previews DorkOS put there.
      watchLoadDeadline={!external}
      resourceErrorCount={resourceErrorCount}
      showEmbedFallback={external}
      copyDiffers={resolved.copyDiffers === true}
      onOpenExternally={onOpenExternally}
      onReload={onReload}
    />
  );
}

interface PreviewFrameProps {
  src: string;
  sandbox: string;
  title: string;
  iframeRef: React.RefObject<HTMLIFrameElement | null>;
  /** Every document the frame loads, including ones the page navigates to itself. */
  onFrameLoad: (frame: HTMLIFrameElement) => void;
  /** Whether to warn when this frame takes too long to fire `load`. */
  watchLoadDeadline: boolean;
  resourceErrorCount: number;
  /** Whether to show the always-on "this site may refuse framing" footer. */
  showEmbedFallback: boolean;
  /** Whether this frame shows a local copy of a published page that differs from what is published. */
  copyDiffers: boolean;
  onOpenExternally: () => void;
  onReload: () => void;
}

/**
 * The frame itself, plus the two things that can be said about a page while it
 * is mounted: it is taking too long, and it failed to load some of its own
 * files. Both are banners above a frame that stays put — a slow or partly broken
 * page is still a page, and unmounting it would throw away a load in progress.
 */
function PreviewFrame({
  src,
  sandbox,
  title,
  iframeRef,
  onFrameLoad,
  watchLoadDeadline,
  resourceErrorCount,
  showEmbedFallback,
  copyDiffers,
  onOpenExternally,
  onReload,
}: PreviewFrameProps) {
  const [loaded, setLoaded] = useState(false);
  const [pastDeadline, setPastDeadline] = useState(false);

  // One clock per mount, and the caller remounts this component per document —
  // so the deadline starts over with each page and never carries across one.
  useEffect(() => {
    if (!watchLoadDeadline) return;
    const timer = setTimeout(() => setPastDeadline(true), FRAME_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [watchLoadDeadline]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showEmbedFallback && (
        // Honest escape hatch: some external sites refuse framing, and that
        // can't be detected cross-origin. Above the frame, because a note under
        // a blank frame reads as "still loading".
        <FrameBanner onOpenExternally={onOpenExternally}>
          If this stays blank, its site doesn’t allow showing it here.
        </FrameBanner>
      )}
      {copyDiffers && (
        <p role="status" className="text-muted-foreground bg-muted px-3 py-1.5 text-xs">
          Your local copy. It differs from the published page. Publish to update it.
        </p>
      )}
      {pastDeadline && !loaded && (
        <FrameBanner onOpenExternally={onOpenExternally} onReload={onReload}>
          This preview is slow to load.
        </FrameBanner>
      )}
      {resourceErrorCount > 0 && (
        <FrameBanner onOpenExternally={onOpenExternally}>
          This page hit {resourceErrorCount === 10000 ? 'at least 10,000' : resourceErrorCount}{' '}
          {resourceErrorCount === 1 ? 'error' : 'errors'} while loading.
        </FrameBanner>
      )}
      <iframe
        ref={iframeRef}
        src={src}
        sandbox={sandbox}
        data-print-source={loaded || undefined}
        onLoad={(event) => {
          setLoaded(true);
          onFrameLoad(event.currentTarget);
        }}
        // White, as every browser draws behind a page that sets no background.
        // Without it, a plain page is black text on the dark app. Only once it
        // has loaded, so opening one in the dark doesn't flash.
        className={cn('min-h-0 w-full flex-1 border-0', loaded && 'bg-white')}
        title={title}
      />
    </div>
  );
}

/** A slim message strip above the frame, with the ways out of what it reports. */
function FrameBanner({
  children,
  onOpenExternally,
  onReload,
}: {
  children: React.ReactNode;
  onOpenExternally: () => void;
  onReload?: () => void;
}) {
  return (
    <div className="text-muted-foreground border-border/60 flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
      <span>{children}</span>
      <span className="flex shrink-0 items-center gap-3">
        {onReload && (
          <button type="button" onClick={onReload} className="text-foreground hover:underline">
            Reload
          </button>
        )}
        <button
          type="button"
          onClick={onOpenExternally}
          className="text-foreground hover:underline"
        >
          Open in your browser
        </button>
      </span>
    </div>
  );
}

/** How long a page may take before "Opening…" shows, so a quick one never flashes it. */
const OPENING_LINE_DELAY_MS = 400;

/** Classes that fade a state in over 150 ms, and not at all under reduced motion. */
const STATE_FADE = 'animate-in fade-in duration-150 ease-out motion-reduce:animate-none';

/** "Opening <title>…", shown only once a page has taken a moment. */
function OpeningLine({ title }: { title: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), OPENING_LINE_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return <div data-slot="opening" className="flex-1" />;
  return (
    <BrowserMessage>
      <p role="status" className={STATE_FADE}>
        Opening {title || 'page'}…
      </p>
    </BrowserMessage>
  );
}

/**
 * A page an agent put on a room's canvas that can't show: its copy is gone, or
 * the room's route didn't answer (DOR-5748). Drawn as the shared empty state,
 * per the canvas error-state design.
 */
function RoomPageProblem({
  kind,
  title,
  onReload,
  onOpenExternally,
}: {
  kind: 'file-gone' | 'unreachable';
  title: string;
  onReload: () => void;
  onOpenExternally: () => void;
}) {
  const reload = { label: 'Reload', onClick: onReload };
  return (
    <div
      role="status"
      className={cn('flex min-h-0 flex-1 items-center justify-center', STATE_FADE)}
    >
      {kind === 'file-gone' ? (
        <EmptyState
          icon={FileX}
          headline={`${title || 'This page'} isn’t in the room’s files`}
          description="It was moved or deleted. Ask whoever shared it to share it again."
          action={reload}
        />
      ) : (
        <EmptyState
          icon={WifiOff}
          headline="Couldn’t open this page"
          description="DorkOS couldn’t reach it. Check your network, then reload."
          action={reload}
          secondaryAction={{ label: 'Open in your browser', onClick: onOpenExternally }}
        />
      )}
    </div>
  );
}

/**
 * One of this install's published pages that can't show here: the viewer is
 * not its owner, so the page stays private to them, or its files are no
 * longer on this computer. Neither offers a reload: it can't bring files back.
 */
function OwnPageProblem({ kind }: { kind: 'private-page' | 'page-gone' }) {
  return (
    <div
      role="status"
      className={cn('flex min-h-0 flex-1 items-center justify-center', STATE_FADE)}
    >
      {kind === 'private-page' ? (
        <EmptyState
          icon={Lock}
          headline="This page is private"
          description="Only its owner can see it here."
        />
      ) : (
        <EmptyState
          icon={FileX}
          headline="This page’s files aren’t here"
          description="Its source folder was moved or deleted on this computer."
        />
      )}
    </div>
  );
}

/** Centered muted message for browser empty/error states. */
function BrowserMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-muted-foreground flex min-h-0 flex-1 flex-col items-center justify-center p-8 text-center">
      {children}
    </div>
  );
}
