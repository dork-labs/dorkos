---
covers:
  - 'feat(heartbeats): a heartbeat that read outside words keeps that mark on what it sends and raises (fewer asks)'
  - "fix(heartbeats): a report keeps the mark of the beats whose lines it passes on, and a marked note goes only to the owner's own chat (fewer asks)"
  - "fix(heartbeats): a marked beat's room post keeps its mark, and a refused one is never moved to a DM (fewer asks)"
  - "fix(heartbeats): a marked note goes only to the chat it was checked against, and a marked beat's DM and post keep the mark (fewer asks)"
  - 'feat(relay): a yes to a marked note covers only the chat its card named; a marked note with no check sends nowhere'
  - 'fix(relay): a note with no readable mark sends nowhere, and a refused marked note writes its row'
  - 'fix(relay): the DM note keeps its post inline for the viewer census, and the tool witness reads a clean chat as startup does (fewer asks)'
  - "fix(heartbeats): a yes sends a marked note only on the check its card named, and a marked beat's post keeps its writer's cap (fewer asks)"
  - 'fix(relay): a yes for a marked note is bound to the chat its card named (fewer asks)'
  - "fix(relay): a marked note sends only to the chat its own call's check found (fewer asks)"
  - "refactor(fewer-asks): keep D's two new modules off the computer side's import closure"
---

### Changed

- When a heartbeat has read words from outside your team, its messages now keep that mark. A note it sends goes only to your own one-to-one chat; a note for any other chat isn't sent, and the skipped note is on the record. Messages it passes on to another agent keep the mark too. A room message waiting for your working hours is checked again when it sends, and is dropped if someone outside the team has joined the room. A later heartbeat that reads those messages starts out marked too.
- An agent's message to a group chat, or to a chat with anyone but you, asks you first when the agent has read outside words in that turn. When nobody can answer, the message is not sent.
