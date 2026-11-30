---
id: 261130-131206
title: The cloud review's second path is a second credential, tried in the same run
status: accepted
created: 2026-11-30
spec: null
superseded-by: null
amends: [261124-174220]
---

# 261130-131206. The cloud review's second path is a second credential, tried in the same run

## Status

Accepted (2026-11-30) by the CI owner (ci-steward), under the operator's standing word of 2026-11-25 to make the pipeline calls. Built in Linear DOR-5189. It stays off until the operator adds a secret, and adding one is still his call alone.

**Amends** [261124-174220](261124-174220-a-required-gate-that-leans-on-an-outside-account-names-its-second-path.md), which stays Accepted. One clause is narrowed: "For the cloud review that means a second subscription sign-in, still not a metered key", and with it the rejected alternative "A metered API key as the second path". A second sign-in is still the second path and is still preferred. A metered key is now wired as well, under its own secret, and is used only when no second sign-in is set. That is the parent's open question ("If none is, the second path has to be something other than a second sign-in, and this record does not say what") answered ahead of time, so the operator can pick either one without another change to the pipeline. Everything else in the parent stands: the gate declares its outside account, the second path needs no person, all accounts out is still red, and the census enforces the declaration.

## Context

The required `pr-gates` check passes on the cloud `security-verdict` or on Security's signed review marker. The cloud verdict comes from the Claude review in `.github/workflows/claude-code-review.yml`, which ran on one secret, `CLAUDE_CODE_OAUTH_TOKEN`. When that account hit its weekly limit on 2026-11-23, every PR lost its verdict, and the retries in `review-redispatch.yml` could not help: they give up after three tries per head, and a weekly limit outlasts them. The signed marker is made by an agent on the same subscription, so it is not a second path either.

The repo's evals already read a secret named `ANTHROPIC_API_KEY` (`.github/workflows/evals.yml`). If the review read the same name, any value set there for evals would quietly turn on metered reviews.

## Decision

We will run the review once more, in the same job, on a second credential when the first run ends on a usage limit.

- **What starts it.** The trusted classifier from the default branch (`scripts/classify-review-failure.sh`, `fallback` mode) answers `oauth`, `api_key` or `none`. It answers `none` unless its `limit` mode saw a usage limit, so a PR's own text cannot start a second review.
- **Which credential.** `CLAUDE_CODE_OAUTH_TOKEN_FALLBACK`, a sign-in from a different account, first. `CLAUDE_REVIEW_API_KEY`, a metered key that only this review reads, second. The review never reads `ANTHROPIC_API_KEY`.
- **The same review.** The second attempt reuses the first's environment, prompt, allowed bots and tool flags by YAML alias, and `scripts/test-review-classifier.sh` pins its whole text. Only the credential differs.
- **One verdict path.** The verdict check and the final gate read whichever attempt ran last. With both out, the check stays red, and the PR's one comment says when the limit resets and that Security can sign the head.
- **The declaration.** `ci/gates.yaml` gains `outside_account` and `second_path`. The review's entry and `pr-gates`' entry name both. The census fails an entry that names an outside account and no second path.

## Consequences

### Positive

- One account running out no longer stops the cloud verdict, once the operator adds a second credential.
- With nothing added, the job behaves as before, so this can land before the operator decides.
- The second attempt cannot gain a power the first lacks, because it has no settings of its own to change.

### Negative

- The job's timeout goes from 25 to 45 minutes, so that two runs at the turn ceiling fit. A runaway now holds a runner longer before it is killed.
- A metered key, if chosen, bills per review that falls through to it. Only reviews whose first account is out reach it, but nothing caps that spend apart from the turn budget.
- The parent's "one alarm per outage" (one issue per outage, closed when the account answers) is not built here. Each PR still gets its own comment when both are out.
- A usage limit first seen in model text after real work is not detected (the classifier's deliberate under-read), so that case still waits for the redispatch retries instead of trying the second credential.
