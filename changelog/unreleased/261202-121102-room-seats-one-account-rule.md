---
covers:
  - "feat(rooms): a room seat's account move follows the one rule every turn uses"
---

### Changed

- An agent in a room now moves to another account by the same rule every other kind of agent work follows. It moves when its account is out of usage or signed out, and the room says why: "Claude5 is signed out, so Atlas is continuing on Claude3." It no longer moves early when its account is only nearly out, so its conversation stays in one chat for longer. It moves onto your main sign-in only if you turned on "Let agents use your main sign-in" in Settings → Runtimes. (DOR-5190)
