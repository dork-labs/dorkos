/**
 * Types for the owner-checks ratchet's rule (`owner-checks.js`), for the checker that counts by
 * resolved binding (`scripts/owner-checks/check-owner-checks.ts`) and the tests.
 */
import type { ESLint } from 'eslint';

/** The baseline file, relative to the server package. */
export declare const BASELINE_FILE: string;
/** The functions that read the owner or test for them, and the wrappers. */
export declare const FUNCTIONS: readonly string[];
/** Where each counted function is declared, relative to `apps/server/src`. */
export declare const FUNCTION_HOMES: Readonly<Record<string, readonly string[]>>;
/** Injected owner tests: a function handed in under one of these names. */
export declare const DEPENDENCIES: readonly string[];
/** Methods and facts, each counted only on the types listed for it. */
export declare const MEMBERS: Readonly<Record<string, readonly string[]>>;
/** The member directory's owner reads and the member's level. */
export declare const DIRECTORY: readonly string[];
/** Where the directory's names are declared, relative to the repo root. */
export declare const DIRECTORY_HOMES: readonly string[];
/** The two places exempt by name, relative to `apps/server/src`. */
export declare const EXEMPT: readonly string[];
/** Every counted name, sorted. */
export declare const COUNTED_NAMES: readonly string[];
/** Whether a path is a test file or fixture. */
export declare function isTestPath(path: string): boolean;
/** A path relative to `apps/server/src` (or `src`), with `/` separators, or null outside it. */
export declare function relativeToSrc(path: string, src?: string): string | null;
/** Whether a path relative to `apps/server/src` is exempt by name. */
export declare function isExempt(rel: string): boolean;
/** The baseline's total for each `file|name`, both sections together. */
export declare function baselineTotals(text: string): Record<string, number>;

declare const plugin: ESLint.Plugin;
export default plugin;
