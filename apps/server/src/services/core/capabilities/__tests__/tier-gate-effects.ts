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
      'routes/marketplace/context.ts':
        'the legacy marketplace mutation routes, which own a response contract the cockpit and CLI depend on; their shared `authorize` helper',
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
      'routes/shapes.ts':
        'POST /api/shapes/:name/applications, which owns its own effect and has no capability twin — shapes is not a registry domain, and minting one purely so authorizeCapability had something to look up would add an agent-invocable path to the effect being closed (DOR-625)',
      'services/core/capabilities/tier-enforcement.ts':
        'the definition itself, plus authorizeCapability next to it',
    },
  },
];
