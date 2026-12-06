---
covers:
  - 'feat(telemetry): operators can send usage data to their own PostHog, or nowhere, and turn the build default off (DOR-5000)'
---

### Added

- If you run DorkOS yourself, you can now choose where usage data goes once someone turns it on. Set `DORKOS_TELEMETRY_SINK=posthog` with `DORKOS_POSTHOG_HOST` and `DORKOS_POSTHOG_KEY` to send it straight to your own PostHog instead of dorkos.ai, or `DORKOS_TELEMETRY_SINK=none` to send it nowhere. If the PostHog address or key is missing, nothing is sent and the log says why. Crash reports from a `dorkos` command run on its own go to dorkos.ai only when the sink is `dorkos` or unset, and are not sent otherwise (DOR-5000)
- `DORKOS_TELEMETRY_DEFAULT=off` keeps every usage data channel off until a person turns it on, on any build, including after the builds we publish start sharing by default (DOR-5000)
