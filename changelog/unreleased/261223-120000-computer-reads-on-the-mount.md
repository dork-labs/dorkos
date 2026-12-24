---
covers:
  - "feat(api): the agent computer's doors move onto the capability mount, with the window as a declared request fact and control in the audit log (DOR-4978)"
  - "fix(server): class the agent computer's doors for outside-text marks (DOR-4978)"
  - "feat(api): the agent computer's state and screen move onto the capability mount, with the window as a declared request fact (DOR-4978)"
---

### Changed

- The agent computer's state, screen and actions (create, start, stop, sign in, start a chat, take control, send a desktop action) now go through the same door as DorkOS's other actions. The addresses, who may call them and the answers stay the same: only the owner, from the DorkOS app. Returning control is unchanged.
- The audit log now records when someone takes or returns control of the agent computer, and the first action under each control. It names who and which computer, never what was typed or clicked.
- In the API document, six operation names change: `computers.get` is now `computers.get_status`, `computers.getFrame` is `computers.get_frame`, `computers.signIn` is `computers.open_sign_in_window`, `computers.createSessions` is `computers.start_chat`, `computers.createControl` is `computers.take_control` and `computers.createInput` is `computers.send_input`. A generated client needs regenerating.
