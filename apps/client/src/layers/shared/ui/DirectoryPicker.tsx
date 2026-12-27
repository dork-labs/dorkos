import { useState, useCallback, useRef, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTransport, useAppStore, type RecentCwd } from '@/layers/shared/model';
import { getAgentDisplayName } from '@dorkos/shared/validation';
import { STORAGE_KEYS } from '@/layers/shared/lib/constants';
import { resolveAgentVisual } from '@/layers/shared/lib/resolve-agent-visual';
import { formatRelativeTime, shortenHomePath } from '@/layers/shared/lib/session-utils';
import { IdentityAvatar } from './identity-avatar';
import { PathBreadcrumb } from './path-breadcrumb';
import { DirectoryPickerPathField } from './directory-picker-path-field';
import { Spinner } from './spinner';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from './responsive-dialog';
import { Folder, FolderOpen, Eye, EyeOff, Clock, FolderPlus, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import { validateAgentName } from '@dorkos/shared/validation';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';

type PickerView = 'browse' | 'recent';

function getInitialView(recentCwds: RecentCwd[], selectedCwd: string | null): PickerView {
  if (recentCwds.length === 0) return 'browse';
  if (recentCwds.length === 1 && recentCwds[0].path === selectedCwd) return 'browse';
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PICKER_VIEW);
    if (raw) {
      const pref = JSON.parse(raw) as { view: PickerView; timestamp: string };
      const age = Date.now() - new Date(pref.timestamp).getTime();
      if (age < 8 * 60 * 60 * 1000) return pref.view;
    }
  } catch {}
  return 'recent';
}

export interface DirectoryPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Callback invoked when a directory is selected. */
  onSelect: (path: string) => void;
  /** Initial path to browse from. Falls back to home directory when omitted. */
  initialPath?: string | null;
  /** Map of directory path -> agent manifest for rendering agent identity in recents. */
  resolvedAgents?: Record<string, AgentManifest | null>;
  /** The dialog's title, when it picks something other than a working folder. */
  title?: string;
  /** One line under the title about where the pick should not go. */
  note?: string;
  /**
   * A field to type a folder path, for one the browser can't reach (an
   * external drive). Enter browses to it; while it holds text, the footer
   * button picks it instead of the browsed folder.
   */
  pathField?: { label: string; placeholder?: string };
  /** The footer button's label. */
  selectLabel?: string;
  /** Leave the dialog open after a pick, so the caller can show a refusal and close it itself. */
  keepOpenOnSelect?: boolean;
  /** The caller's refusal for the last pick, shown above the footer. */
  error?: string | null;
  /** A pick is running; the footer button waits. */
  pending?: boolean;
  /**
   * Open on the folder browser, ignoring recent working folders. For a pick
   * where a project folder is not the usual answer (moving a backup, DOR-4253).
   */
  browseOnly?: boolean;
}

/** Modal dialog for browsing the filesystem and selecting a working directory. */
export function DirectoryPicker({
  open,
  onOpenChange,
  onSelect,
  initialPath,
  resolvedAgents,
  title = 'Select working folder',
  note,
  pathField,
  selectLabel = 'Use this folder',
  keepOpenOnSelect = false,
  error,
  pending = false,
  browseOnly = false,
}: DirectoryPickerProps) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const { recentCwds } = useAppStore();
  const [currentPath, setCurrentPath] = useState(initialPath || '');
  const [showHidden, setShowHidden] = useState(false);
  const [view, setView] = useState<PickerView>(() =>
    browseOnly ? 'browse' : getInitialView(recentCwds, initialPath ?? null)
  );

  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderError, setNewFolderError] = useState<string | null>(null);
  const newFolderInputRef = useRef<HTMLInputElement>(null);

  const [typedPath, setTypedPath] = useState('');
  // Each opening starts with an empty typed path.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTypedPath('');
  }

  const onClose = useCallback(() => onOpenChange(false), [onOpenChange]);

  const { data, isLoading } = useQuery({
    queryKey: ['directory', currentPath, showHidden],
    queryFn: () => transport.browseDirectory(currentPath || undefined, showHidden),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  const typed = typedPath.trim();
  const handleSelect = useCallback(() => {
    // A typed path wins over the browsed folder: it is the one the person named last.
    const chosen = typed || (view === 'browse' ? data?.path : undefined);
    if (!chosen) return;
    onSelect(chosen);
    if (!keepOpenOnSelect) onClose();
  }, [typed, view, data?.path, onSelect, onClose, keepOpenOnSelect]);

  const handleBrowseTyped = useCallback((path: string) => {
    setCurrentPath(path);
    setView('browse');
  }, []);

  const handleViewChange = useCallback((v: PickerView) => {
    setView(v);
    try {
      localStorage.setItem(
        STORAGE_KEYS.PICKER_VIEW,
        JSON.stringify({ view: v, timestamp: new Date().toISOString() })
      );
    } catch {}
  }, []);

  const handleNavigate = useCallback((dirPath: string) => {
    setCurrentPath(dirPath);
    setView('browse');
    // Clicking into a folder is a new choice; a stale typed path must not win over it.
    setTypedPath('');
  }, []);

  const handleRecentSelect = useCallback(
    (dirPath: string) => {
      onSelect(dirPath);
      onClose();
    },
    [onSelect, onClose]
  );

  const startCreatingFolder = useCallback(() => {
    setIsCreatingFolder(true);
    setNewFolderName('');
    setNewFolderError(null);
  }, []);

  const cancelCreatingFolder = useCallback(() => {
    setIsCreatingFolder(false);
    setNewFolderName('');
    setNewFolderError(null);
  }, []);

  const handleNewFolderNameChange = useCallback((value: string) => {
    setNewFolderName(value);
    if (!value) {
      setNewFolderError(null);
      return;
    }
    const result = validateAgentName(value);
    setNewFolderError(result.valid ? null : (result.error ?? 'Choose a different name.'));
  }, []);

  const confirmCreateFolder = useCallback(async () => {
    if (!data?.path || !newFolderName || newFolderError) return;
    try {
      const result = await transport.createDirectory(data.path, newFolderName);
      setIsCreatingFolder(false);
      setNewFolderName('');
      setNewFolderError(null);
      // Invalidate to refetch the listing with the new folder visible
      await queryClient.invalidateQueries({ queryKey: ['directory', currentPath, showHidden] });
      // Auto-navigate into the new folder
      handleNavigate(result.path);
    } catch (err) {
      toast.error('Couldn’t make that folder.', {
        description: err instanceof Error ? err.message : 'Try another name or place.',
      });
    }
  }, [
    data,
    newFolderName,
    newFolderError,
    transport,
    queryClient,
    currentPath,
    showHidden,
    handleNavigate,
  ]);

  // Focus the input when the new folder row appears
  useEffect(() => {
    if (isCreatingFolder) {
      newFolderInputRef.current?.focus();
    }
  }, [isCreatingFolder]);

  // A browse-only pick never offers recent working folders.
  const showRecents = recentCwds.length > 0 && !browseOnly;
  const toggleBtn = (active: boolean, position: 'left' | 'right') =>
    `p-1.5 transition-colors ${position === 'left' ? 'rounded-l-md' : 'rounded-r-md'} ${
      active ? 'bg-accent text-foreground' : 'text-muted-foreground/40 hover:text-muted-foreground'
    }`;

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="max-h-[85vh] max-w-lg gap-0 overflow-hidden p-0 sm:rounded-xl">
        {/* Header */}
        <ResponsiveDialogHeader className="space-y-0 border-b px-4 py-3">
          <ResponsiveDialogTitle className="text-sm font-medium">{title}</ResponsiveDialogTitle>
          {note && <p className="text-muted-foreground pt-1 text-xs">{note}</p>}
        </ResponsiveDialogHeader>

        {/* Navigation bar */}
        <div className="bg-muted/30 flex items-center gap-2 overflow-x-auto border-b px-4 py-2">
          <div className="flex flex-shrink-0 items-center rounded-md border">
            {showRecents && (
              <button
                type="button"
                onClick={() => handleViewChange('recent')}
                className={toggleBtn(view === 'recent', 'left')}
                aria-label="Recent folders"
                title="Recent"
              >
                <Clock className="size-(--size-icon-sm)" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                handleViewChange('browse');
                handleNavigate('');
              }}
              className={toggleBtn(view === 'browse', showRecents ? 'right' : 'left')}
              aria-label="Browse folders"
              title="Browse"
            >
              <Folder className="size-(--size-icon-sm)" />
            </button>
          </div>

          {view === 'browse' ? (
            <>
              <PathBreadcrumb
                path={data?.path ?? null}
                maxSegments={5}
                onSegmentClick={handleNavigate}
                size="md"
              />
              <div className="flex-1" />
              <button
                type="button"
                onClick={startCreatingFolder}
                className="hover:bg-accent flex-shrink-0 rounded p-1 transition-colors max-md:p-2"
                aria-label="New folder"
                title="New folder"
              >
                <FolderPlus className="text-muted-foreground size-(--size-icon-sm)" />
              </button>
              <button
                type="button"
                onClick={() => setShowHidden(!showHidden)}
                className="hover:bg-accent flex-shrink-0 rounded p-1 transition-colors max-md:p-2"
                aria-label={showHidden ? 'Hide hidden folders' : 'Show hidden folders'}
                title={showHidden ? 'Hide hidden folders' : 'Show hidden folders'}
              >
                {showHidden ? (
                  <Eye className="text-muted-foreground size-(--size-icon-sm)" />
                ) : (
                  <EyeOff className="text-muted-foreground size-(--size-icon-sm)" />
                )}
              </button>
            </>
          ) : (
            <span className="text-muted-foreground px-1 text-xs">Recent</span>
          )}
        </div>

        {/* Content area */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {view === 'browse' ? (
            <>
              {isLoading && !data ? (
                <div className="flex h-20 items-center justify-center">
                  <Spinner size="md" className="text-muted-foreground" label="Loading folders" />
                </div>
              ) : data?.entries.length === 0 ? (
                <div className="flex h-20 items-center justify-center">
                  <p className="text-muted-foreground/60 text-xs">No subdirectories</p>
                </div>
              ) : (
                <div className="py-1">
                  {isCreatingFolder && (
                    <div className="flex items-center gap-2 px-4 py-1.5">
                      <FolderPlus className="text-muted-foreground size-(--size-icon-md) flex-shrink-0" />
                      <input
                        ref={newFolderInputRef}
                        type="text"
                        value={newFolderName}
                        onChange={(e) => handleNewFolderNameChange(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void confirmCreateFolder();
                          if (e.key === 'Escape') cancelCreatingFolder();
                        }}
                        placeholder="folder-name"
                        aria-label="New folder name"
                        className={`focus-ring min-w-0 flex-1 rounded border bg-transparent px-2 py-0.5 text-sm outline-none ${
                          newFolderError ? 'border-destructive' : 'border-border'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => void confirmCreateFolder()}
                        disabled={!newFolderName || !!newFolderError}
                        aria-label="Create folder"
                        className="hover:bg-accent flex-shrink-0 rounded p-0.5 transition-colors disabled:opacity-30"
                      >
                        <Check className="size-(--size-icon-sm)" />
                      </button>
                      <button
                        type="button"
                        onClick={cancelCreatingFolder}
                        aria-label="Cancel new folder"
                        className="hover:bg-accent flex-shrink-0 rounded p-0.5 transition-colors"
                      >
                        <X className="text-muted-foreground size-(--size-icon-sm)" />
                      </button>
                    </div>
                  )}
                  {isCreatingFolder && newFolderError && (
                    <p className="text-destructive px-4 pb-1 text-xs">{newFolderError}</p>
                  )}
                  {data?.parent && (
                    <button
                      type="button"
                      onClick={() => handleNavigate(data.parent!)}
                      className="hover:bg-accent flex w-full items-center gap-2 px-4 py-1.5 text-left transition-colors"
                    >
                      <Folder className="text-muted-foreground size-(--size-icon-md)" />
                      <span className="text-muted-foreground text-sm">..</span>
                    </button>
                  )}
                  {data?.entries.map((entry) => (
                    <button
                      type="button"
                      key={entry.path}
                      onClick={() => handleNavigate(entry.path)}
                      className="hover:bg-accent flex w-full items-center gap-2 px-4 py-1.5 text-left transition-colors"
                    >
                      <FolderOpen className="text-muted-foreground size-(--size-icon-md)" />
                      <span className="truncate text-sm">{entry.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="py-1">
              {recentCwds.slice(0, 10).map((recent) => {
                const agent = resolvedAgents?.[recent.path] ?? null;
                const { color, emoji, nickname } = resolveAgentVisual({
                  id: agent?.id ?? recent.path,
                  color: agent?.color,
                  icon: agent?.icon,
                  nickname: agent?.nickname,
                });

                return (
                  <button
                    type="button"
                    key={recent.path}
                    onClick={() => handleRecentSelect(recent.path)}
                    className="hover:bg-accent flex w-full items-center gap-2 px-4 py-1.5 text-left transition-colors"
                  >
                    {agent ? (
                      <>
                        {/* `IdentityAvatar` told `kind="agent"`, not the
                            `AgentAvatar` wrapper: this file is `shared/ui`,
                            which may not import `entities/`. The shared disc
                            derives the same square/fill/Bot face from `kind`,
                            which is exactly why that prop exists. */}
                        <IdentityAvatar
                          aria-hidden
                          kind="agent"
                          color={color}
                          emoji={emoji}
                          nickname={nickname}
                          size="xs"
                          className="shrink-0"
                        />
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">
                          {getAgentDisplayName(agent)}
                        </span>
                        <span className="text-muted-foreground truncate text-xs">
                          {shortenHomePath(recent.path)}
                        </span>
                      </>
                    ) : (
                      <>
                        <Folder className="text-muted-foreground size-(--size-icon-md) flex-shrink-0" />
                        <span className="text-muted-foreground min-w-0 flex-1 truncate text-sm">
                          {shortenHomePath(recent.path)}
                        </span>
                      </>
                    )}
                    <span className="text-muted-foreground/50 text-2xs ml-auto flex-shrink-0">
                      {formatRelativeTime(recent.accessedAt)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {pathField ? (
          <div className="border-t px-4 py-3">
            <DirectoryPickerPathField
              label={pathField.label}
              placeholder={pathField.placeholder}
              value={typedPath}
              onChange={setTypedPath}
              onBrowse={handleBrowseTyped}
              error={error}
            />
          </div>
        ) : (
          error && (
            <p role="alert" className="text-destructive border-t px-4 py-3 text-xs">
              {error}
            </p>
          )
        )}

        {/* Footer */}
        <div className="bg-muted/20 flex items-center justify-end gap-2 border-t px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="hover:bg-accent rounded-md px-3 py-1.5 text-xs transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSelect}
            disabled={pending || (!typed && (!data?.path || view !== 'browse'))}
            className="bg-primary text-primary-foreground hover:bg-primary/90 rounded-md px-3 py-1.5 text-xs transition-colors disabled:opacity-50"
          >
            {selectLabel}
          </button>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
