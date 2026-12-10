---
covers:
  - 'feat(permissions): agents change how many agent chats run at once by their access level (DOR-3441 follow-up)'
  - 'fix(permissions): bind the before value into an agent-chats raise, and check its reason (DOR-3441 follow-up)'
  - 'fix(permissions): test the moved-setting refusal and share the hidden-character check (DOR-3441 follow-up)'
---

### Changed

- Your agents can now change how many agent chats run at once, by the access you give them. Lowering it never asks. Raising it asks you first, unless you set **Change how many agent chats run at once** to Allowed for that agent under **DorkOS settings** on its Permissions page. The agent has to say why, and each change shows in Activity with the old and new number. (DOR-3441)
- A chat that read words DorkOS can't vouch for can never raise this limit, whatever its access. The most anyone can set is 64, and lowering it never stops a chat that is already running. (DOR-3441)
