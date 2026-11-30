---
covers:
  - 'feat(relay): a home marks which linked computers are agent computers, from the link code (DOR-5286)'
  - "fix(relay): the v1 fallback also reads the v0.141.0 hubs' answer, and the notes say what is built (DOR-5286)"
  - "fix(relay): the v1 fallback on Security's exact rules, the pin says it linked over v1, and the link messages join Security's paths (DOR-5286)"
---

### Note for people upgrading

- Going back to an older DorkOS after this update can unlink your computers, and then you link them again. On a hub, linking or removing any computer after the update makes an older DorkOS forget every linked computer, old ones included. On a linked computer, linking it, pausing it or changing what the web may do there makes an older DorkOS forget its hub (DOR-5286).
