---
covers:
  - 'feat(api): returning control of the agent computer and why a framed page has no DorkOS scripts move onto the capability mount'
---

### Changed

- In the API document, two operation names change: `computers.deleteControl` is now `computers.return_control`, and `workbench.createBridge` is `workbench.check_frame_scripts`. The addresses, who may call them and what they answer are the same. A generated client needs regenerating.
