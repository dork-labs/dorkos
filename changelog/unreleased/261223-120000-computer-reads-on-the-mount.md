---
covers:
  - "feat(api): the agent computer's state and screen move onto the capability mount, with the window as a declared request fact (DOR-4978)"
---

### Changed

- Reading the agent computer's state and its screen now goes through the same door as DorkOS's other actions. The addresses, who may call them and the answers stay the same: only the owner, from the DorkOS app.
- In the API document, two operation names change: `computers.get` is now `computers.get_status`, and `computers.getFrame` is `computers.get_frame`. A generated client needs regenerating.
