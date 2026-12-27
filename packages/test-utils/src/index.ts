// db helpers exported via '@dorkos/test-utils/db' subpath (not barrel)
// to avoid pulling Node.js-only @dorkos/db into jsdom test environments.
//
// React helpers are exported via '@dorkos/test-utils/react-helpers' for the same
// reason, in the other direction: react-helpers.tsx contains JSX, so re-exporting
// it here would drag JSX into every Node-only consumer of the barrel. Those
// consumers (@dorkos/server, @dorkos/evals) use a Node tsconfig with no `jsx`
// option, so tsc fails with TS6142 the moment their test files enter a
// typechecked program.
//
// decisionModelConformance is exported via '@dorkos/test-utils/decision-model-conformance'
// only: its one consumer is @dorkos/decisions, and keeping it off the barrel keeps
// every other suite from loading the decision-model port it never uses.
export * from './block-buddy-vectors.js';
export * from './capability-conformance.js';
export * from './community-conformance.js';
export * from './directory-membership-vectors.js';
export * from './connector-conformance.js';
export * from './fake-agent-runtime.js';
export * from './fake-community-adapter.js';
export * from './fake-community-conduct.js';
//
// listeningServer / swappableServer are exported via
// '@dorkos/test-utils/listening-server' only, for a third reason: WEIGHT. Their
// consumers are route tests, and several of those call `vi.resetModules()`
// between tests, which re-evaluates every dynamically imported module. Pulling
// the whole barrel (FakeAgentRuntime, the conformance suites, the scenario
// table) into config.test.ts to reach a 40-line http helper measured +7s across
// its 41 resets, and pushed its first `beforeEach` past the 10s hook timeout.
export * from './fake-connector-provider.js';
export * from './fake-memory-provider.js';
export * from './memory-conformance.js';
export * from './mock-factories.js';
export * from './mock-heartbeat-transport.js';
export * from './mock-hub-transport.js';
export * from './mock-connector-spending-transport.js';
export * from './mock-connector-writes-back-transport.js';
export * from './mock-connector-agent-allowance-transport.js';
export * from './mock-remote-access.js';
export * from './mock-todos.js';
export * from './mock-global-mcp.js';
export * from './mock-pages.js';
export * from './mock-programs.js';
export * from './mock-send-policy.js';
export * from './mock-telemetry-destinations.js';
export * from './runtime-conformance.js';
export * from './runtime-conformance-reads.js';
export * from './runtime-conformance-session-list.js';
export * from './runtime-conformance-package-commands.js';
export * from './runtime-conformance-turn-permission.js';
export * from './runtime-guard-conformance.js';
export * from './sse-helpers.js';
export * from './sse-test-helpers.js';
export * from './test-scenarios.js';
