---
covers:
  - 'feat(telemetry): official builds take the per-build telemetry default (DOR-4999)'
---

### Changed

- Official builds (the Mac app, the Windows alpha, npm and the official Docker image) now share anonymous usage data by default: a daily ping, marketplace install counts and a few named feature-usage events. DorkOS tells you first. With npm you see a notice in your terminal, and sending starts the next time DorkOS starts. The Docker image usually can't tell where it runs, so it waits for a choice. The Mac and Windows apps show a card first. It never carries your prompts, code, files or chats (DOR-4999)
- In the EU, the EEA, the UK and Switzerland, or when DorkOS can't tell where you are, nothing is sent until you choose. The card has two equal buttons, **Don't share** and **Share** (DOR-4999)
- If you link DorkOS to a DorkOS account while sharing is on, your usage data is tied to that account from the next time you link. It is then no longer anonymous to us. The link uses a random account id, never your name or email. If you already turned account linking off, it stays off (DOR-4999)
- Builds from source still send nothing unless you turn it on (DOR-4999)
- Crash reports and AI run summaries stay off until you turn them on, on every build (DOR-4999)

### Note for people upgrading

- An answer you already gave is kept. If you said no, nothing changes. If you never answered, you see the new notice or card before anything is sent (DOR-4999)
- To turn sharing off, run `dorkos telemetry disable`, press **Turn off sharing** on the card, or use Settings → Privacy & Data. `DO_NOT_TRACK=1` turns off everything DorkOS sends, on every build. To ship an image with the default off, set `DORKOS_TELEMETRY_DEFAULT=off` (DOR-4999)
