import * as React from 'react';
import { Bot, Zap } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ResponsivePopover,
  ResponsivePopoverTrigger,
  ResponsivePopoverContent,
  ResponsivePopoverTitle,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  Badge,
  Separator,
} from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import { useModels } from '@/layers/entities/session';
import type { EffortLevel } from '@dorkos/shared/types';
import { ModelCardsSkeleton, ModelLoadError, ModelSelectionList } from './ModelSelectionList';
import { statusModelLabel } from '../lib/status-labels';
import { STATUS_ITEM_TRIGGER_CLASS } from '../lib/status-item-classes';

const EFFORT_LABELS: Record<EffortLevel, { label: string; description: string }> = {
  none: { label: 'None', description: 'No reasoning' },
  minimal: { label: 'Minimal', description: 'Near-zero thinking' },
  low: { label: 'Low', description: 'Fastest responses' },
  medium: { label: 'Medium', description: 'Moderate thinking' },
  high: { label: 'High', description: 'Deep reasoning' },
  max: { label: 'Max', description: 'Maximum thinking' },
  xhigh: { label: 'XHigh', description: 'Beyond maximum' },
};

/** Animation transition for section content when switching models. */
const SECTION_TRANSITION = { duration: 0.15, ease: 'easeOut' } as const;

/** Effort level selector rendered as pill/segment buttons. */
function EffortSection({
  effortLevels,
  effort,
  onChangeEffort,
}: {
  effortLevels: EffortLevel[];
  effort: EffortLevel | null;
  onChangeEffort: (effort: EffortLevel | null) => void;
}) {
  return (
    <div>
      <div className="text-muted-foreground text-2xs mb-2 font-medium tracking-wide uppercase">
        Effort
      </div>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Effort level">
        <TogglePill
          role="radio"
          label="Default"
          isSelected={effort === null}
          onClick={() => onChangeEffort(null)}
        />
        {effortLevels.map((level) => (
          <TogglePill
            key={level}
            role="radio"
            label={EFFORT_LABELS[level].label}
            description={EFFORT_LABELS[level].description}
            isSelected={effort === level}
            onClick={() => onChangeEffort(level)}
          />
        ))}
      </div>
    </div>
  );
}

/** Mode toggle pill for Fast mode. */
function ModeSection({
  supportsFastMode,
  fastMode,
  onChangeFastMode,
}: {
  supportsFastMode: boolean;
  fastMode: boolean;
  onChangeFastMode: (enabled: boolean) => void;
}) {
  if (!supportsFastMode) return null;

  return (
    <div>
      <div className="text-muted-foreground text-2xs mb-2 font-medium tracking-wide uppercase">
        Mode
      </div>
      <div className="flex gap-1.5">
        <TogglePill
          role="switch"
          label="Fast"
          icon={<Zap className="size-3" />}
          isSelected={fastMode}
          onClick={() => onChangeFastMode(!fastMode)}
        />
      </div>
    </div>
  );
}

/**
 * Pill button shared by the effort-level radios and the mode-toggle switch;
 * `role` picks the ARIA semantics, an optional `description` wraps it in a
 * tooltip, an optional `icon` prefixes the label.
 */
function TogglePill({
  role,
  label,
  description,
  icon,
  isSelected,
  onClick,
}: {
  role: 'radio' | 'switch';
  label: string;
  description?: string;
  icon?: React.ReactNode;
  isSelected: boolean;
  onClick: () => void;
}) {
  const pill = (
    <button
      role={role}
      aria-checked={isSelected}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150',
        isSelected
          ? 'bg-primary text-primary-foreground'
          : 'bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground'
      )}
    >
      {icon}
      {label}
    </button>
  );

  if (!description) return pill;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{pill}</TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        {description}
      </TooltipContent>
    </Tooltip>
  );
}

export interface ModelConfigPopoverProps {
  /** Anchor the error card's Choose model action when the status line omits the chip. */
  anchorOnly?: boolean;
  model: string;
  onChangeModel: (model: string) => void;
  effort: EffortLevel | null;
  onChangeEffort: (effort: EffortLevel | null) => void;
  fastMode: boolean;
  onChangeFastMode: (enabled: boolean) => void;
  /** When true, the trigger is disabled (e.g. no active session). */
  disabled?: boolean;
  /** Active session id; scopes the model list to its runtime (omitted = server default). */
  sessionId?: string;
  /** Resolved runtime (e.g. `'codex'`) so a not-yet-started session still shows the right models. */
  runtime?: string | null;
  /**
   * The session runs on DorkOS credits. When the server answers with the
   * models credits serve (`paidFromCredits`), the popover says so; its error
   * line names the credits list.
   */
  onCredits?: boolean;
  /**
   * Say it in as few pixels as possible — set below the status line's widest
   * tier. Keeps the model name and drops the effort and Fast badges, which the
   * Session panel and this popover both still report.
   */
  compact?: boolean;
}

/**
 * Model configuration popover for the status bar. Opens a panel above the
 * trigger with grouped card selection for models, effort levels, and mode
 * toggles; stays open until the user clicks outside or hits Escape.
 */
export function ModelConfigPopover({
  anchorOnly,
  model,
  onChangeModel,
  effort,
  onChangeEffort,
  fastMode,
  onChangeFastMode,
  disabled,
  sessionId,
  runtime,
  onCredits,
  compact,
}: ModelConfigPopoverProps) {
  const {
    data: models,
    isLoading,
    isError,
    refetch,
  } = useModels({
    sessionId,
    runtime: runtime ?? undefined,
  });
  const modelList = models ?? [];
  const selectedModel = modelList.find((m) => m.value === model);

  // The ONE answer to "can this model be given a thinking effort at all" — read
  // by the Effort control below AND by the trigger's effort badge, deliberately
  // the same expression rather than two. Switching to a model with no effort
  // support used to take the control away while the status line kept reading
  // `Haiku 4.5 · High`: a setting the person could no longer change, still
  // being advertised as in force (DOR-1445). A model that is not in the
  // catalogue yet (still loading, or unknown to this runtime) counts as "no",
  // because a claim we cannot back is worse than a badge that arrives a beat
  // late.
  const showEffort = Boolean(
    selectedModel?.supportsEffort && (selectedModel.supportedEffortLevels?.length ?? 0) > 0
  );

  const showModes = selectedModel?.supportsFastMode ?? false;

  // Badges are the first thing the status line gives up when it narrows: effort
  // and Fast are settings, and this popover plus the Session panel both still
  // report them. The model's NAME is what the line is for, so it always stays.
  const effortLabel = !compact && showEffort && effort ? EFFORT_LABELS[effort].label : null;
  const showFastBadge = !compact && fastMode;

  // Build status bar trigger content
  const trigger = anchorOnly ? (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute bottom-0 left-0 size-0"
      data-testid="model-config-trigger"
    />
  ) : (
    <button
      disabled={disabled}
      className={cn(
        STATUS_ITEM_TRIGGER_CLASS,
        'items-center gap-1 disabled:cursor-not-allowed disabled:opacity-40'
      )}
      data-testid="model-config-trigger"
    >
      <Bot className="size-(--size-icon-xs) shrink-0" />
      <span className="truncate">{statusModelLabel(model, modelList) || 'Choose model'}</span>
      {effortLabel && (
        <>
          <span className="text-muted-foreground text-2xs">·</span>
          <Badge size="xs">{effortLabel}</Badge>
        </>
      )}
      {showFastBadge && (
        <>
          <span className="text-muted-foreground text-2xs">·</span>
          <Badge size="xs">
            <Zap className="mr-0.5 inline size-2.5" />
            Fast
          </Badge>
        </>
      )}
    </button>
  );

  if (disabled) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">{trigger}</span>
        </TooltipTrigger>
        <TooltipContent side="top">Send a message first</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <ResponsivePopover>
      <ResponsivePopoverTrigger asChild>{trigger}</ResponsivePopoverTrigger>
      <ResponsivePopoverContent
        side="top"
        align="start"
        className="w-120 max-w-[calc(100vw-1.5rem)] p-3"
        data-testid="model-config-popover"
      >
        <ResponsivePopoverTitle>Model</ResponsivePopoverTitle>
        {modelList.some((m) => m.paidFromCredits) && (
          // Who pays decides the menu: on credits, once the service says which
          // formats its models are in, it is the service's list (DOR-2636),
          // whatever the runtime. Until then the runtime's own menu shows, and
          // says nothing new. The rows say so themselves, so a Codex or
          // OpenCode session on credits reads the same as a Claude Code one.
          <p className="text-muted-foreground text-2xs mb-2" data-testid="model-credits-note">
            {modelList.some((m) => m.creditsListOutOfDate)
              ? 'Models your DorkOS credits cover. This list may be out of date.'
              : 'Models your DorkOS credits cover'}
          </p>
        )}

        {isLoading && <ModelCardsSkeleton />}
        {isError && (
          <ModelLoadError
            onRetry={() => refetch()}
            message={
              onCredits
                ? 'Couldn’t load the models DorkOS credits cover. Your model stays as it is.'
                : undefined
            }
          />
        )}
        {!isLoading && !isError && (
          <ModelSelectionList
            models={modelList}
            selectedModel={model}
            onChangeModel={onChangeModel}
            emptyMessage={
              onCredits ? 'DorkOS credits don’t cover a model for this runtime yet.' : undefined
            }
          />
        )}

        {/* Stable key: effort/mode changes within the same model must not re-trigger
         * exit→enter animation (that causes a visible blank gap). */}
        <AnimatePresence>
          {!isLoading && !isError && (showEffort || showModes) && (
            <motion.div
              key="config"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={SECTION_TRANSITION}
            >
              <Separator className="my-3" />
              <div className="text-muted-foreground text-2xs mb-3 font-medium tracking-wide uppercase">
                Configuration
              </div>
              <div className="space-y-3">
                {showEffort && (
                  <EffortSection
                    effortLevels={selectedModel!.supportedEffortLevels!}
                    effort={effort}
                    onChangeEffort={onChangeEffort}
                  />
                )}
                {showModes && (
                  <ModeSection
                    supportsFastMode={selectedModel?.supportsFastMode ?? false}
                    fastMode={fastMode}
                    onChangeFastMode={onChangeFastMode}
                  />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </ResponsivePopoverContent>
    </ResponsivePopover>
  );
}
