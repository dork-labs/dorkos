---
covers:
  - "feat(api): a held room message's full text is for people"
  - 'feat(api): a mounted action may need a key at Full autonomy'
  - "feat(api): a held room message's words are on the person's card alone"
  - 'feat(api): the card for a held room message shows every word'
  - 'feat(api): the card for a held room message names the room and shows its words'
  - 'feat(api): rooms, their members and their messages move onto the capability mount'
  - "refactor(api): a person's own call may leave no audit row where it is listed"
  - 'refactor(api): a guarded chat route matches no body to its path'
  - 'refactor(api): the API document names every status a capability declares'
  - 'refactor(api): a step-up hold may name the owner the server resolved'
  - 'refactor(api): a mounted write may refuse a query field it does not read'
  - 'refactor(api): a body taken as one field is described as the body itself'
  - 'refactor(api): what a capability opens may end with its sign-in or its key'
  - 'feat(api): a mounted action can learn whether a sign-in was asked for'
---

### Changed

- Opening a room, changing it, adding and moving members, posting, replying and reacting now go through the same door as DorkOS's other actions.
- When an agent's post, reply or new room sent over the API has to wait for your yes, the answer is `202` with `status: "approval_required"`, and nothing is written until you approve. For a post or a reply, the approval card names the room and shows the whole message, up to 15,000 characters. An agent that lists waiting approvals gets the card without the message's words.
