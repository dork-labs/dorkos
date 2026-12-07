---
covers:
  - "fix(extensions): an updated mini app's approval says it's an update from the earlier version (DOR-4984)"
  - "fix(extensions): an update's row names only a newer version of the approved copy, within the row's length (DOR-4984)"
  - "fix(extensions): an update's approval shows its versions one way, v1.2.0 → v1.3.0 (DOR-4984)"
  - 'fix(extensions): a paused update with no new power says it was updated (DOR-4984)'
---

### Changed

- When an updated mini app waits in Activity, it says it is an update from the version you last allowed, and what the new version asks for beyond it ("Allow the Flow update? v1.2.0 → v1.3.0. It now also wants to connect to api.example.com."), instead of reading like a new install. This holds when only new places wait and the app keeps running. (DOR-4984)
