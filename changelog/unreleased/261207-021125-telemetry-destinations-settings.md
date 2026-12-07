---
covers:
  - 'feat(settings): owners can add their own destinations for usage data in Privacy & Data (DOR-5000)'
---

### Added

- Settings → Privacy & Data has an **Advanced sharing** section. There the owner sees where shared usage data goes, adds a PostHog project, an OpenTelemetry logs endpoint or another DorkOS-format ingest, sends each a test event, and turns sending to dorkos.ai off or on. Keys are typed once and never shown again. A setting your server's environment decides shows locked and names the variable (DOR-5000)
