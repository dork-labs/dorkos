import { useState, useCallback } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import {
  playCelebration,
  isSingleEmoji,
  newSessionTarget,
  reportClientError,
} from '@/layers/shared/lib';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  DirectoryPicker,
} from '@/layers/shared/ui';
import { useImportProjectsStore, useAgentBirthStore, useTransport } from '@/layers/shared/model';
import { beginSessionNavigation, useLiveLocation } from '@/layers/entities/session';
import { OpenMeshNotice } from '@/layers/entities/mesh';
import { EveryAgentAccessNotice, useEveryAgentConnectorGrants } from '@/layers/entities/connectors';
import { useConfig, useIsHub } from '@/layers/entities/config';
import { SELECTABLE_RUNTIME_TYPES } from '@/layers/entities/runtime';
import { useAgentCreationStore } from '../model/store';
import { useCreateAgent } from '../model/use-create-agent';
import { useConfigureForm } from '../model/use-configure-form';
import { useOfferSchedules } from '../model/use-offer-schedules';
import type { WizardStep, SelectedTemplate } from '../lib/wizard-types';
import { STEP_HEADERS } from '../lib/wizard-types';
import { resolveSuggestionPool } from '../lib/name-suggestions';
import { buildKickoffMessage, type KickoffOrigin } from '@dorkos/shared/kickoff-prompts';
import { AgentGallery } from './AgentGallery';
import { NamingStep } from './NamingStep';
import { ArrivalConfirm } from './ArrivalConfirm';
import {
  TemplateReviewNotice,
  templateReviewOf,
  type TemplateBrings,
} from './TemplateReviewNotice';

/**
 * The global agent-creation dialog. Controlled by `useAgentCreationStore`.
 *
 * Fullscreen on desktop, a drawer on mobile. Two entry shapes:
 * - Generic (⌘K, sidebar +, /agents, session tab +) → the gallery (M2) →
 *   naming (M3): pick "Design your own" or a ready-made agent, then name it.
 * - Seeded from an offer (a Shape's agent) → the arrival confirm (M1) → create
 *   in one click, or "Customize first" to reach the naming step pre-filled.
 */
export function CreateAgentDialog() {
  const { isOpen, seed, onCreated, close } = useAgentCreationStore();
  const openImport = useImportProjectsStore((s) => s.open);
  const createAgent = useCreateAgent();
  const navigate = useNavigate();
  const transport = useTransport();
  const readLocation = useLiveLocation();

  // Wizard navigation state.
  const [step, setStep] = useState<WizardStep>('gallery');
  const [template, setTemplate] = useState<SelectedTemplate | null>(null);

  // Sync step from store when the dialog opens (React "adjust state on prop
  // change"). A seed lands on the arrival confirm (M1); otherwise the gallery.
  const [prevIsOpen, setPrevIsOpen] = useState(false);
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setTemplate(null);
      setStep(seed ? 'arrival' : 'gallery');
    }
  }

  // Seeds for the naming step, derived from the chosen template or the offer.
  // A gallery template's icon wins; failing that, a seeded offer's icon
  // (e.g. a marketplace agent package) seeds the face.
  const seedIcon =
    seed?.template.icon && isSingleEmoji(seed.template.icon) ? seed.template.icon : undefined;
  // `null` when nothing chose a face. It must not fall back to a default emoji:
  // the wizard would then submit that default as though the user had picked it,
  // and every agent made here would wear the same face instead of the one the
  // server seeds from its id (DOR-949).
  const faceSeed =
    template?.icon && isSingleEmoji(template.icon) ? template.icon : (seedIcon ?? null);
  const { data: config, isPending: configPending } = useConfig();
  const inheritsRuntime = seed?.origin === 'shape-offer' && seed.template.runtime === undefined;
  const runtimePending = inheritsRuntime && configPending;
  const runtimeFallback = inheritsRuntime
    ? SELECTABLE_RUNTIME_TYPES.find((type) => type === config?.executionDefaults?.runtime)
    : undefined;

  // What the offered package will run on its own. An agent package never sees
  // the install confirmation dialog, so this dialog is where that gets said
  // (DOR-644). Fetched from the moment the dialog opens so the answer is usually
  // already there by the time a person has finished reading the card. The store
  // clears `seed` on both close and generic open, so a non-null seed is always a
  // live offer.
  // A gallery agent from the marketplace is an offer too: it is created
  // through the marketplace installer, held to what its preview showed
  // (DOR-2325), so its preview is asked for as a seeded offer's is.
  const offerPackage =
    seed?.packageName !== undefined
      ? seed
      : template?.packageName !== undefined
        ? { packageName: template.packageName, marketplace: template.marketplace }
        : null;
  const offerSchedules = useOfferSchedules(offerPackage);
  // A hub holds none of the person's projects, so the wizard offers no import there.
  const importHere = useIsHub() ? undefined : handleImport;
  // Where a marketplace agent lives: its package's own folder, so updates find
  // it. The person's name for it is its display name.
  const packageDirectory =
    offerPackage && offerSchedules.packageAgentName && config?.dorkHome
      ? `${config.dorkHome}/agents/${offerSchedules.packageAgentName}`
      : undefined;
  // A custom template that brings settings or programs is shown before the
  // agent is created from it (DOR-2325).
  const [templateReview, setTemplateReview] = useState<TemplateBrings | null>(null);

  const form = useConfigureForm({
    step,
    templateName: template?.displayName ?? null,
    seedDisplayName: seed?.template.displayName ?? null,
    faceSeed,
    runtimeSeed: seed?.template.runtime,
    runtimeFallback,
  });
  const canCreate = form.canSubmit && !runtimePending;

  // Preview + suggestion inputs for the naming step.
  const suggestionPool = resolveSuggestionPool(
    template
      ? {
          name: template.name,
          description: template.description,
          category: template.category,
          tags: template.tags,
        }
      : seed
        ? { name: seed.template.displayName, description: seed.template.persona }
        : undefined
  );
  const jobLine = template
    ? (template.description ?? 'A ready-made agent.')
    : seed?.template.persona
      ? seed.template.persona
      : 'You’ll define the job together in your first chat.';
  const previewCapabilities = template
    ? (template.tags ?? [])
    : (seed?.template.capabilities ?? []);

  function resetAll() {
    form.reset();
    setTemplateReview(null);
    setTemplate(null);
    setStep('gallery');
  }

  const handleSelectTemplate = useCallback((next: SelectedTemplate) => {
    setTemplate(next);
    setStep('naming');
  }, []);

  const handleDesignYourOwn = useCallback(() => {
    setTemplate(null);
    setStep('naming');
  }, []);

  function handleBackFromNaming() {
    setStep(seed ? 'arrival' : 'gallery');
  }

  /**
   * Leave the creation dialog for the standalone import flow (contract item 8).
   *
   * Known wrinkle: `close()` clears a host's one-shot `onCreated` hook, so a
   * mid-onboarding detour into import does NOT advance onboarding — after Done
   * the user lands back on the discovery step, which is a coherent (if
   * unceremonious) place to continue. Re-arming would mean threading the hook
   * through the import store and defining Done-with-zero-joins semantics;
   * deferred until onboarding needs it.
   */
  function handleImport() {
    close();
    resetAll();
    openImport();
  }

  function handleCreate(approvedTemplateHash?: string) {
    if (!canCreate || createAgent.isPending) return;
    // A marketplace agent (a gallery pick or a seeded offer) is created through
    // the marketplace installer, held to what its preview showed (DOR-2325).
    // Anything else with a source is a template: cloned, and shown first when
    // it brings settings or programs. A shape offer has no source.
    const packageOffer =
      offerPackage?.packageName !== undefined && offerSchedules.approval
        ? {
            package: {
              name: offerPackage.packageName,
              ...(offerPackage.marketplace ? { marketplace: offerPackage.marketplace } : {}),
              ...offerSchedules.approval,
            },
          }
        : undefined;
    const templateSource = packageOffer ? undefined : (template?.source ?? seed?.template.source);
    const isStillWanted = onCreated ? null : beginSessionNavigation(readLocation);
    createAgent.mutate(
      {
        name: form.slug,
        displayName: form.displayName.trim() || undefined,
        runtime: form.runtime,
        ...(!packageOffer && form.directoryOverride ? { directory: form.directoryOverride } : {}),
        ...(form.icon ? { icon: form.icon } : {}),
        ...(packageOffer ?? {}),
        ...(templateSource ? { template: templateSource } : {}),
        ...(approvedTemplateHash ? { approvedTemplateHash } : {}),
        // A seeded offer carries its own voice + abilities through to create. For
        // a marketplace agent the persona is the package's own description — an
        // honest starting soul, not the blank default.
        ...(seed?.template.persona ? { persona: seed.template.persona } : {}),
        ...(seed?.template.capabilities?.length
          ? { capabilities: seed.template.capabilities }
          : {}),
      },
      {
        onSuccess: (data) => {
          const displayName = data.displayName ?? data.name;
          const origin: KickoffOrigin = template || seed ? 'template' : 'design-your-own';
          // The first acknowledged chat for this agent claims its greeting, even if another
          // chat opens while the creator's own allocation is pending or fails.
          useAgentBirthStore.getState().defer({
            name: data.name,
            displayName,
            agentId: data.id,
            icon: data.icon,
            color: data.color,
            bornAt: data.registeredAt,
            path: data._path,
            runtime: data.runtime,
            kickoffMessage: buildKickoffMessage(origin, {
              displayName,
              capabilities: data.capabilities,
            }),
          });
          playCelebration();
          close();
          resetAll();
          if (onCreated) {
            onCreated();
            return;
          }
          if (!isStillWanted?.()) return;
          void newSessionTarget(
            transport,
            { agentId: data.id, runtime: data.runtime },
            { isStillWanted }
          )
            .then((target) => {
              if (isStillWanted()) return navigate(target);
            })
            .catch((error: unknown) => {
              reportClientError(transport, error);
              if (isStillWanted()) toast.error('Couldn’t open a new chat.');
            });
        },
        // A template that needs reviewing is shown here (`isShownInline` keeps
        // it out of the toast); every other failure is the shared toast's.
        onError: (error) => {
          const review = templateReviewOf(error);
          if (review) setTemplateReview(review);
        },
      }
    );
  }

  function handleOpenChange(open: boolean) {
    if (!open) {
      close();
      resetAll();
    }
  }

  // Apps shared with every agent reach this one too, so what it inherits is
  // said right above Create, and Create waits until DorkOS knows (ADR
  // 260926-192625). A failed check does not block: the notice says it failed.
  const inheritance = useEveryAgentConnectorGrants(isOpen);
  const inheritanceNotice = (
    <EveryAgentAccessNotice agentName={form.displayName || seed?.template.displayName || ''} />
  );

  const header = STEP_HEADERS[step];
  // Per-step canvas width: the gallery spreads across the fullscreen frame,
  // naming holds a tighter two-column composition, arrival stays narrow.
  const stepMaxWidth =
    step === 'gallery' ? 'max-w-6xl' : step === 'naming' ? 'max-w-5xl' : 'max-w-2xl';

  return (
    <ResponsiveDialog open={isOpen} onOpenChange={handleOpenChange} defaultFullscreen>
      <ResponsiveDialogContent className="flex flex-col gap-0 p-0">
        {/* The arrival confirm (M1) owns its own title/face — it ships no
            header title, so the generic header renders only for the other steps. */}
        {'title' in header && (
          <ResponsiveDialogHeader className="shrink-0 border-b px-5 py-4">
            <ResponsiveDialogTitle>{header.title}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>{header.description}</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
        )}

        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {header.description}
        </span>

        {/* Composed fullscreen canvas: the inner wrapper's `my-auto` centers
            every step vertically while it underflows, and collapses to normal
            top-anchored scrolling the moment content exceeds the viewport. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6 sm:px-8">
          <div className={`mx-auto my-auto w-full ${stepMaxWidth}`}>
            <AnimatePresence mode="wait">
              <motion.div
                key={step}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              >
                {step === 'gallery' && (
                  <AgentGallery
                    onDesignYourOwn={handleDesignYourOwn}
                    onSelectTemplate={handleSelectTemplate}
                    onImport={importHere}
                  />
                )}
                {step === 'arrival' && seed && (
                  <ArrivalConfirm
                    seed={seed}
                    runtime={runtimePending ? undefined : form.runtime}
                    packageSchedules={offerSchedules.schedules}
                    isCheckingOffer={offerSchedules.isChecking}
                    offerCheckFailed={offerSchedules.failed}
                    offerRefusal={offerSchedules.refusal}
                    resolvedDirectory={packageDirectory ?? form.resolvedDirectory}
                    canSubmit={form.canSubmit}
                    isCreating={createAgent.isPending}
                    inheritance={inheritanceNotice}
                    isCheckingInheritance={inheritance.isPending}
                    onCreate={() => handleCreate()}
                    onCustomize={() => setStep('naming')}
                    onNotNow={() => handleOpenChange(false)}
                  />
                )}
                {step === 'naming' && (
                  <NamingStep
                    form={{ ...form, canSubmit: canCreate }}
                    suggestionPool={suggestionPool}
                    jobLine={jobLine}
                    previewCapabilities={previewCapabilities}
                    onBack={handleBackFromNaming}
                    onImportInstead={importHere}
                    onCreate={() => handleCreate()}
                    isCreating={createAgent.isPending}
                    packageSchedules={offerSchedules.schedules}
                    offerCheckFailed={offerSchedules.failed}
                    offerRefusal={offerSchedules.refusal}
                    isCheckingOffer={offerSchedules.isChecking}
                    packageDirectory={packageDirectory}
                    inheritance={inheritanceNotice}
                    isCheckingInheritance={inheritance.isPending}
                    templateReview={
                      templateReview ? (
                        <TemplateReviewNotice
                          template={templateReview}
                          isCreating={createAgent.isPending}
                          onCreateAnyway={() => handleCreate(templateReview.contentHash)}
                          onCancel={() => setTemplateReview(null)}
                        />
                      ) : undefined
                    }
                  />
                )}
              </motion.div>
            </AnimatePresence>

            {/* The wall this agent is about to hit, said before it hits it: a
                new agent lands in its own project and cannot message the ones
                already here. Only on the steps that end in a Create button —
                the gallery is still browsing — and only when there is another
                agent to be cut off from and the switch is off. */}
            {step !== 'gallery' && <OpenMeshNotice className="mt-6" />}
          </div>
        </div>

        <DirectoryPicker
          open={form.directoryPickerOpen}
          onOpenChange={form.setDirectoryPickerOpen}
          initialPath={form.directoryOverride || form.defaultDirectory}
          onSelect={(path) => {
            form.setDirectoryOverride(path);
            if (!form.directoryOpen) form.setDirectoryOpen(true);
          }}
        />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
