---
covers:
  - 'feat(runs): the seat rule and the send store for a direct send (DOR-5318)'
  - "feat(runs): the seat and send tables' migration, as space data on the side map (DOR-5318)"
  - "feat(sessions): a program's key holds its level and reach on every chat door (DOR-5325)"
  - 'feat(sessions): a key holds its own level and reach on every chat door (DOR-5325)'
  - "fix(sessions): hardening for a key's reach (DOR-5325)"
  - "fix(sessions): hardening for a key's reach, round two (DOR-5325)"
  - 'fix(sessions): a program key keeps its own work-claim doors (DOR-5325)'
  - "fix(sessions): hardening for a key's reach, round three (DOR-5325)"
  - "fix(sessions): hardening for a key's reach covers main's newest capability (DOR-5325)"
---

### Changed

- A chat message sent with one of your API keys now runs at that key's own level, and DorkOS treats the message as coming from outside unless you turned on **Trust its words** for that key. Once you have an owner account, a chat message sent with no key runs at the lowest level, where every action past reading waits for you.
- Keys set to **All chats**, and keys with no setting yet, keep reaching all chats. The ones with no setting join the notice that lists them. If a script needs every chat, check that its key is set to **All chats**. A chat message from a key with no level set runs at **Read only**, so if a script asks an agent to do more than read, the agent now waits for your yes. To change either one, open Settings → Login & security → Programs and pick the key. Chat messages from the command line's own saved key always run at Read only, so make a separate key for a script that uses it.
