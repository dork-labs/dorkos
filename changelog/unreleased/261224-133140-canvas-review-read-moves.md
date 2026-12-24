---
covers:
  - "feat(api): a room canvas document's review moves to its own path and onto the capability mount (DOR-4978)"
---

### Changed

- The address that reads both copies of a file under review on a room's canvas moved, from `GET /api/rooms/{id}/canvas/{documentId}/diff` to `GET /api/rooms/{id}/canvas/documents/{documentId}/diff`. Who may read it and what it answers stay the same. Putting a reviewed file back keeps its old address.
- In the API document, `rooms.getCanvasDiff` is now `rooms.read_canvas_diff`. A generated client needs regenerating.
