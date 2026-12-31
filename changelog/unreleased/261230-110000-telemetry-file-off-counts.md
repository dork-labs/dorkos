---
covers:
  - 'fix(telemetry): a false in config.json stops that channel'
---

### Fixed

- Setting `telemetry.usage`, `telemetry.heartbeat` or `telemetry.install` to `false` in `config.json` now stops that data from being sent, even if you never made a choice about sharing. Before, DorkOS ignored it until you did.
- If you never made a choice, sharing stops when you update, and DorkOS tells you about it once more before it starts again. If you had set one of these to `false` in the file, set it again after you update, because DorkOS can't tell it from its own old default.
- Docker: if DorkOS was sharing from your container and you never made a choice, sharing stays off after the update until you turn it on with `dorkos telemetry enable --channel <name>`, or see the card in the app while signed in as the owner.
- If `config.json` is damaged so badly that DorkOS can't read it, usage-data sharing is off until you choose again.
- A notice printed in an agent's shell no longer counts as you having seen it.
