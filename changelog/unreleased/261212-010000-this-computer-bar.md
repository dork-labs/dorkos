---
covers:
  - 'feat(api): a capability can require the caller at this computer; the load gate and shell check move onto the mount (DOR-4978)'
---

### Changed

- The waiting line of heavy jobs, its three actions, and going on without the shell check now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, the answers and who may use them are the same. Only a person at the computer running DorkOS can use them.
- In the API document, these five have new operation names: `system.getLoadGateWaiting` is now `system.load_gate_waiting`, `system.letThroughLoadGateJob` is now `system.let_load_gate_job_through`, `system.markLoadGateJobUrgent` is now `system.mark_load_gate_job_urgent`, `system.moveLoadGateJobToFront` is now `system.move_load_gate_job_to_front`, and `system.continueWithoutShellCheck` is now `system.continue_without_shell_check`. A generated client needs regenerating.
