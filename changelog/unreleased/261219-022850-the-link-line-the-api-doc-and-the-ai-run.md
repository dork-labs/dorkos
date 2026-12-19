---
covers:
  - 'fix(telemetry): the link line, the API doc and the AI run preview say what is really sent (DOR-5723)'
---

### Fixed

- When `DO_NOT_TRACK` is set, linking a computer no longer says it ties your usage counts to your account. Nothing is sent, so nothing is tied.
- The AI runs example in Settings › Privacy & data now shows every kind of event a turn can send: the turn, its run summary and one step per tool it used.
