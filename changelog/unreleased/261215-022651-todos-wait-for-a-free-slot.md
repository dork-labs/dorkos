### Changed

- A to-do you give an agent now waits its turn: the agent works one at a time by default, in your To-dos order, and starts the next when the last one's chat ends. Raise "To-dos at once" on the agent's Work queue page to run more. (DOR-5701, DOR-5702)
- The Work queue's on/off switch and "stop every agent" now hold to-dos too. A paused agent's to-dos start when you resume it. (DOR-5701)

### Removed

- The Work queue's "Starts per day" limit. There is no daily cap on an agent's to-dos. (DOR-5701)

### Note for people upgrading

- Items already in an agent's Work queue stay there but don't start until they move into to-dos in a coming update. (DOR-5704)
