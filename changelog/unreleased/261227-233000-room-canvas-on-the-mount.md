---
covers:
  - 'feat(api): following somebody in a room, changing its canvas and giving it files move onto the capability mount'
---

### Changed

- Putting something on a room's canvas, changing it and closing it go through the same door as DorkOS's other actions.
- When an agent has to wait for your yes to put something on a room's canvas or change it, the answer is `202` with `status: "approval_required"`, and nothing changes until you approve. The approval card names the room and shows what would go up: its kind, its title, and its full text, file path or web address. A picture or other file stored inside the document shows as its type and size. For a change, or for opening something that is already on the canvas, it also names the document it would replace. A card holds up to 15,000 characters, and says so if there are more. An agent that lists waiting approvals gets the card without those words.
