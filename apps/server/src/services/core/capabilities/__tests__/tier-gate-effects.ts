/**
 * The gate-bypass scan's entries for the tier gate itself: who may run it for an
 * effect they perform themselves, and who may decide a tier
 * (`gate-bypass-scan.test.ts` says how the list works).
 *
 * @module services/core/capabilities/__tests__/tier-gate-effects
 */
import type { ProtectedEffect } from './bypass-identity.js';

/** Running the tier gate outside `registry.invoke`, and deciding a tier. */
export const TIER_GATE_EFFECTS: ProtectedEffect[] = [
  {
    what: 'runs the tier gate for a caller that performs the effect itself, instead of via registry.invoke',
    call: 'authorizeCapability(',
    allowed: {
      'routes/run-stream-admission.ts':
        'one run’s stream, which a capability cannot serve: it asks the gate `runs.get` runs before it opens, so an area blocked for a caller is blocked there too (DOR-5321)',
      'services/core/capabilities/caller-split/declaration.ts':
        'an agent’s call to a capability that answers people and agents differently, decided as the older action it stands for before `registry.invoke` runs it (DOR-4978)',
      'services/core/capabilities/tier-enforcement.ts': 'the definition itself',
    },
  },
  {
    what: 'runs the tier gate once for one action a caller performs several times itself',
    call: 'authorizeCapabilityBatch(',
    allowed: {
      'services/core/capabilities/caller-split/declaration.ts':
        'an agent’s update of several packages, decided as the installs it stands for; only the ids on `MAY_ASK_AS_ONE` get this far (DOR-4978)',
      'services/core/capabilities/tier-enforcement.ts': 'the definition itself',
    },
  },
  {
    what: 'decides a permission tier, and is therefore the whole gate',
    call: 'enforceCapabilityTier(',
    allowed: {
      // When DOR-4868 removes this helper, the registry.ts entry must return and
      // registry.ts must call enforceCapabilityTier directly again.
      'services/core/capabilities/package-review/continuation.ts':
        'the registry invoke gate, extracted for DOR-4868; ordinary requests call enforceCapabilityTier, and only a same-session/input one-shot grant with the exact content token can continue (DOR-467)',
      'services/core/capabilities/tier-enforcement.ts':
        'the definition itself, plus authorizeCapability and authorizeCapabilityBatch next to it',
    },
  },
];
