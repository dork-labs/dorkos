---
covers:
  - "feat(api): the DorkOS account's organization, credits and hosted-space reads and its owner writes move onto the capability mount (DOR-4978)"
  - 'fix(api): the six cloud owner-write rows name the account-owner bar, as Security ruled (DOR-4978)'
  - 'fix(client): read the link-flow stop and link check answers as their types (DOR-4978)'
  - "refactor(server): build the Agent browser doors' deps beside the doors (DOR-4978)"
---

### Changed

- Thirteen DorkOS account actions now go through the same door as DorkOS's other actions: your organizations, seats and members, your credits, your hosted spaces and moves, handing a seat back, stopping a link, checking the link, undoing and dismissing credits notes, and cancelling a move. Nothing changes for you: the addresses, who may use them and the answers stay the same.
- In the API, two refusals no longer list the fields that failed: a move size that isn't a number, and a credits note dismissal that names no note. Each keeps its code and its sentence.
