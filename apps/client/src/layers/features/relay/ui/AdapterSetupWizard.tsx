import { Fragment } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/layers/shared/ui/dialog';
import { Button } from '@/layers/shared/ui/button';
import { Spinner } from '@/layers/shared/ui';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { AdapterManifest, CatalogInstance } from '@dorkos/shared/relay-schemas';
import { StepIndicator } from './wizard/StepIndicator';
import { ConfigureStep } from './wizard/ConfigureStep';
import { TestStep } from './wizard/TestStep';
import { ConfirmStep } from './wizard/ConfirmStep';
import { AgentStep } from './wizard/AgentStep';
import { SetupGuideSheet } from './SetupGuideSheet';
import { useAdapterWizard } from './wizard/use-adapter-wizard';

// Re-export for backward compatibility (used by tests and other consumers).
export { unflattenConfig } from './wizard/adapter-config-utils';

interface AdapterSetupWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  manifest: AdapterManifest;
  existingInstance?: CatalogInstance & { config?: Record<string, unknown> };
  /** All adapter IDs currently in use — used to generate a non-colliding default ID for new instances. */
  existingAdapterIds?: string[];
  /**
   * The config field to focus when the dialog opens, in place of the first
   * input (Name). "Add people" opens straight at the list (DOR-3859).
   */
  focusField?: string;
}

/** Four-step dialog for adding or editing adapter instances. */
export function AdapterSetupWizard({
  open,
  onOpenChange,
  manifest,
  existingInstance,
  existingAdapterIds = [],
  focusField,
}: AdapterSetupWizardProps) {
  const wizard = useAdapterWizard({
    manifest,
    existingInstance,
    existingAdapterIds,
    onOpenChange,
  });

  const {
    step,
    isEditMode,
    adapterId,
    label,
    setLabel,
    botUsername,
    guideOpen,
    setGuideOpen,
    form,
    visibleFields,
    bindAgentId,
    setBindAgentId,
    bindStrategy,
    setBindStrategy,
    agentOptions,
    isSaving,
    hasSetupSteps,
    setupStepIndex,
    currentSetupStep,
    testConnection,
    handleContinue,
    handleBack,
    handleSave,
    handleOpenChange,
    handleRetryTest,
  } = wizard;

  // One line per step, picked here so each reads as its own short sentence.
  const stepDescription = {
    agent: 'Pick who answers messages here.',
    configure: currentSetupStep?.description ?? 'Fill in the settings this needs.',
    test: 'Checking the connection…',
    confirm: 'Check it over, then save.',
  }[step];

  return (
    <Fragment>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          className="flex max-h-[85vh] max-w-lg flex-col"
          onOpenAutoFocus={(event) => {
            // `config-field-<key>` is the id ConfigFieldInput gives each field.
            const field = focusField && document.getElementById(`config-field-${focusField}`);
            if (!field) return;
            event.preventDefault();
            field.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {isEditMode ? `Edit ${manifest.displayName}` : `Add ${manifest.displayName}`}
            </DialogTitle>
            <DialogDescription>{stepDescription}</DialogDescription>
          </DialogHeader>

          <div className="min-h-0 space-y-4 overflow-y-auto py-2">
            <StepIndicator current={step} showAgentStep={!isEditMode} />

            <AnimatePresence mode="wait">
              <motion.div
                key={step}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                {step === 'agent' && (
                  <AgentStep
                    agentOptions={agentOptions}
                    agentId={bindAgentId}
                    onAgentIdChange={setBindAgentId}
                    strategy={bindStrategy}
                    onStrategyChange={setBindStrategy}
                  />
                )}

                {step === 'configure' && (
                  <ConfigureStep
                    manifest={manifest}
                    label={label}
                    onLabelChange={setLabel}
                    fields={visibleFields}
                    form={form}
                    currentSetupStep={currentSetupStep}
                    hasSetupGuide={Boolean(manifest.setupGuide)}
                    onOpenGuide={() => setGuideOpen(true)}
                  />
                )}

                {step === 'test' && (
                  <TestStep
                    isPending={testConnection.isPending}
                    isSuccess={testConnection.isSuccess}
                    isError={testConnection.isError}
                    errorMessage={testConnection.error?.message}
                    botUsername={botUsername}
                    onRetry={handleRetryTest}
                  />
                )}

                {step === 'confirm' && (
                  <form.Subscribe selector={(s: { values: Record<string, unknown> }) => s.values}>
                    {(values: Record<string, unknown>) => (
                      <ConfirmStep
                        manifest={manifest}
                        adapterId={adapterId}
                        isEditMode={isEditMode}
                        values={values}
                        botUsername={botUsername}
                        agentName={
                          agentOptions.find((a) => a.id === bindAgentId)?.name || bindAgentId
                        }
                      />
                    )}
                  </form.Subscribe>
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          <DialogFooter className="flex items-center justify-between sm:justify-between">
            <div>
              {(step === 'test' || step === 'confirm') && (
                <Button variant="ghost" onClick={handleBack} disabled={isSaving}>
                  <ArrowLeft className="mr-1 size-4" />
                  Back
                </Button>
              )}
              {step === 'configure' && (hasSetupSteps ? setupStepIndex > 0 : !isEditMode) && (
                <Button variant="ghost" onClick={handleBack}>
                  <ArrowLeft className="mr-1 size-4" />
                  Back
                </Button>
              )}
            </div>

            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              {step === 'agent' && (
                <Button onClick={handleContinue} disabled={!bindAgentId}>
                  Continue
                  <ArrowRight className="ml-1 size-4" />
                </Button>
              )}
              {step === 'configure' && (
                <Button onClick={handleContinue}>
                  Continue
                  <ArrowRight className="ml-1 size-4" />
                </Button>
              )}
              {/* Test step: one forward button. "Skip" before a passing test
                  (idle/failed), "Continue" once the test succeeds — never both,
                  which previously read as two identical buttons. */}
              {step === 'test' && !testConnection.isPending && !testConnection.isSuccess && (
                <Button variant="ghost" onClick={handleContinue}>
                  Skip
                </Button>
              )}
              {step === 'test' && testConnection.isSuccess && (
                <Button onClick={handleContinue}>
                  Continue
                  <ArrowRight className="ml-1 size-4" />
                </Button>
              )}
              {step === 'confirm' && (
                <Button onClick={handleSave} disabled={isSaving}>
                  {isSaving && <Spinner className="mr-2" />}
                  {isEditMode ? 'Save changes' : 'Connect'}
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {manifest.setupGuide && (
        <SetupGuideSheet
          open={guideOpen}
          onOpenChange={setGuideOpen}
          title={manifest.displayName}
          content={manifest.setupGuide}
        />
      )}
    </Fragment>
  );
}
