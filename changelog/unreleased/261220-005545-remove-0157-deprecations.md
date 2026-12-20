---
covers:
  - 'chore: remove the APIs deprecated for removal in 0.157'
  - 'fix: keep select heights and drop the last endpoint hash mentions'
---

### Removed

- `@dork-labs/ui`: the Button variants `default` and `outline` are gone. Use `primary` and `secondary`, which look the same. `SelectTrigger`'s `responsive` prop is gone too; use `density="compact"`.
- The HTTP API no longer sends a chat's `trackerItem` (read `trackerItems`, which lists the same item) or a registered endpoint's `hash` (it always matched `subject`). Agents no longer see `hash` in the endpoint list either.
- `.agents/harness.manifest.json` keys `skillWrappers`, `commandMappings`, `instructionProjections` and `skillBundles` are no longer part of the format. A manifest that still has them keeps working, and `dorkos harness sync` still says to remove them.
