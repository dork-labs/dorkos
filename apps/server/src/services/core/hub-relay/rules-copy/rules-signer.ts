/**
 * The home's rules signer (spec `space-computer-contract` §5.6, step W10): it
 * builds a run's copy, raises the run's version, and signs the copy's
 * canonical bytes with the home's key under the rules label only.
 *
 * Its ports keep it apart from its sources: the rules come from a
 * {@link RulesBuilderPort} (step 6's C16 builder), the most a copy may live
 * from a {@link RulesLeasePort} (the agent's runner lease, W18), and the version
 * from a {@link RulesVersionPort} (`turn_runs.rules_version`, through
 * `services/runs/rules-version/`). Every copy, a renewal included, takes a new
 * version, so a computer never sees one twice.
 *
 * The home key's rules-only signer is handed in by startup
 * ({@link setRulesCopySigner}), so this domain never imports `core/hub`.
 *
 * @module services/core/hub-relay/rules-copy/rules-signer
 */
import {
  RULES_COPY_MAX_LIFE_MS,
  encodeRulesCopyBody,
  type RulesCopy,
  type SignedRulesCopy,
} from '@dorkos/shared/wire/rules';

/** What a copy is for, beyond its rules, version and life. */
export type RulesCopyRun = Omit<RulesCopy, 'version' | 'lifeMs' | 'rules'>;

/** Builds the rules a run's copy carries: step 6's C16 builder. */
interface RulesBuilderPort {
  /**
   * The rules for one run now, or `null` when there are none to give.
   *
   * @param run - The run the copy is for.
   */
  rules(run: RulesCopyRun): RulesCopy['rules'] | null;
}

/** Raises a run's rules version. `turn_runs.rules_version` on the home. */
interface RulesVersionPort {
  /**
   * Raise the run's version and return it.
   *
   * @param runId - The run.
   * @returns The new version, or `null` when there is no such run.
   */
  next(runId: string): number | null;
}

/** How long a copy may live: its agent's runner lease on that computer (W18). */
interface RulesLeasePort {
  /**
   * How long the computer's own lease of the run's agent can still last, in
   * whole milliseconds; 0 when it holds none.
   *
   * @param run - The run the copy is for.
   */
  leftMs(run: RulesCopyRun): number;
}

/** What the signer needs. */
export interface RulesSignerPorts {
  readonly builder: RulesBuilderPort;
  readonly versions: RulesVersionPort;
  readonly lease: RulesLeasePort;
  /** Signs a copy's bytes; the signer startup handed in by default. */
  readonly sign?: (data: Uint8Array) => Buffer;
}

/** The home key's rules-only signer; none until startup wires it. */
let homeSign: ((data: Uint8Array) => Buffer) | null = null;

/**
 * Wire the home key's rules-only signer (`signRulesCopyWithHubKey` in
 * `services/core/hub`). Startup calls it once; until then, and in a test that
 * wires nothing, signing a copy throws, so no copy goes out unsigned.
 *
 * @param sign - Signs a rules copy's bytes, and nothing else; `null` withdraws it.
 */
export function setRulesCopySigner(sign: ((data: Uint8Array) => Buffer) | null): void {
  homeSign = sign;
}

/** The signer startup wired, or a throw when there is none. */
function wiredSign(data: Uint8Array): Buffer {
  if (!homeSign) throw new Error('No rules copy signer is wired.');
  return homeSign(data);
}

/** Why a copy was not signed. Each is refused out loud; nothing is cut short. */
export type RulesSignRefusal = 'no_run' | 'no_rules' | 'no_runner_lease' | 'too_large' | 'shape';

/** A signed copy, and the copy it signs. */
export interface SignedCopy {
  readonly signed: SignedRulesCopy;
  readonly copy: RulesCopy;
}

/**
 * Build, version and sign one copy. It never outlives its agent's runner lease
 * on that computer (W18): with none left, nothing is signed.
 *
 * @param run - The run the copy is for.
 * @param ports - The builder, the version source and the signer.
 * @param lifeMs - The copy's life at most; 5 minutes by default.
 */
export function signRulesCopy(
  run: RulesCopyRun,
  ports: RulesSignerPorts,
  lifeMs: number = RULES_COPY_MAX_LIFE_MS
): { ok: true; value: SignedCopy } | { ok: false; reason: RulesSignRefusal } {
  const leaseLeftMs = ports.lease.leftMs(run);
  if (leaseLeftMs < 1) return { ok: false, reason: 'no_runner_lease' };
  const rules = ports.builder.rules(run);
  if (rules === null) return { ok: false, reason: 'no_rules' };
  const version = ports.versions.next(run.runId);
  if (version === null) return { ok: false, reason: 'no_run' };
  const copy: RulesCopy = { ...run, version, lifeMs: Math.min(lifeMs, leaseLeftMs), rules };
  const encoded = encodeRulesCopyBody(copy);
  if (!encoded.ok) return encoded;
  const signature = (ports.sign ?? wiredSign)(encoded.bytes);
  const signed: SignedRulesCopy = {
    runId: run.runId,
    copy: new TextDecoder().decode(encoded.bytes),
    signature: signature.toString('base64url'),
  };
  return { ok: true, value: { signed, copy } };
}
