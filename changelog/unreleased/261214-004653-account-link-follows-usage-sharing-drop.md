---
covers:
  - 'feat(telemetry): account link follows usage sharing; drop the checkbox (DOR-5008)'
  - 'fix(cloud-link): say where to turn usage sharing off (DOR-5008)'
---

### Changed

- Linking this computer to your DorkOS account no longer has a separate "Link usage counts to your account" checkbox. Your usage data is tied to your account only while usage sharing is on, so turning usage sharing off, or unlinking, stops it (it does not undo an earlier link). If you turned account linking off before, it stays off. (DOR-5008)
