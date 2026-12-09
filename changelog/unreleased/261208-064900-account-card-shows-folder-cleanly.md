---
covers:
  - 'fix(approvals): the account card shows its folder cleanly and the write checks the real folder (DOR-5626)'
  - 'fix(approvals): a card that found no agent fits no agent at the write (DOR-5626)'
---

### Fixed

- The card asking to move an agent to another account shows the agent's folder cleanly, with any hidden character in the folder's name shown as a visible mark. A yes applies only to the exact agent and folder the card was raised for. (DOR-5626)
- The record no longer ties an approval made with login off to the owner's account. (DOR-5626)
