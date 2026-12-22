# One game on three outputs (Q-164)

- Each output that has entries in the game gets its own runtime, built during preparation and started together at activation. An output with nothing on it has no runtime: it stays black and costs no Caspar process.
- Every output runtime is created with `manageSpx:false`. The application runs the one SPX; three outputs never start three.
- Stop goes straight to the output's renderer and never waits behind a start or restart on that output's serial chain, the same rule as the manager's priority Stop. Stop everything sends Stop to all three at once; an output with nothing on it counts as stopped.
- A command that names no output acts on the lowest-numbered output with entries. Stop from the Game Day page names none and blacks every output (Q-171).
- Exchange media keeps the provider's own cache for every output (the provider refuses any other cache folder); a local folder stage still gets its own cache per output.

## Moving an item between outputs at this PC (Q-165)

- A move is kept per game and item in `output-moves.json` beside the per-game runtime folders (an event id has no dot, so it never names a game's folder). It is written to a temp file in the same folder, synced, then renamed, so a crash leaves the old file or the new one. At most 64 games are kept, the oldest dropped first.
- At preparation his move for that game wins over the catalog's `output` (EVENT_CATALOG_3.md section 4); another game uses the Scheduler's number. A file that is not well formed is ignored (the Scheduler's numbers apply) and the next move rewrites it. A file that cannot be read right now (locked, for example) is tried three times, then again at the next preparation or move: until it reads, a preparation uses the Scheduler's numbers and a move is refused, so saved moves are never overwritten.
- A move is refused while the item is on its output: its output is showing, still drawing (a fade in or out), or faulted (its picture is unknown). This covers every runtime of that game not yet closed, so also one whose start and close both failed. A showing output's runtime names the entry its slide belongs to, so only that entry is held; while it draws or is faulted, every entry in its lineup is.
- A move never changes a runtime that is already built: it is saved for the next preparation of the game. Whether the drag and drop on Game Day (Q-092) prepares again at once is that row's choice.
- A move's game is the Game Day event id; its item is the button's id in that game's lineup (a local folder event is its own single item).

## A whole game, every button on its output (Q-171)

- On a source machine Game Day lists games, not buttons. `playbackCatalog.read` hands the manager a `lineup`: each button's id, output and own profile, in the catalog's order. The manager groups them by output (a move at this PC first) and builds one runtime per output with all of its buttons as one deck.
- Order and output come from the Scheduler's catalog, but the approvals that allow playback do not carry them, so each catalog pass writes them, before any approval, to `game-lineups.json` beside the runtime folders (temp file, sync, rename). A cached start and an offline start read the same file. While a game is on its buttons keep their place and output (EVENT_CATALOG_3.md section 4); buttons added then go last. A malformed file is ignored and rewritten; one that cannot be read right now refuses the start rather than guess an output. So does a game with nothing saved yet (a PC just updated): the catalog is read at once and the next start works. A button the file does not name is left out until a pass names it. Only with the exchange folder gone and nothing saved does everything play on Output 1.
- Every button keeps its own approval, provider driver and admission token. All of them are checked at preparation, at activation and while the game runs: one button losing its approval stops the game's preparation, because a game that quietly starts without a sponsor's button is worse than one that says no.
- Buttons that are only waiting for the Scheduler are left out, so an unfinished button does not hold back the finished ones. With the exchange folder gone, so are buttons with no pinned copy on this PC. If that leaves none, all stay and the refusal gives the reason.
- An output sends only in the time all of its buttons allow (the intersection). The game counts as on, and is protected from replacement, in the time any of them allows (the union).
- A deck of several buttons serves each one's snapshot under its own number (`/piraiders/media/lineup-…/<index>/…`) and never merges the snapshots, so each file is still checked against its own signed snapshot.
- The page's controls name the output chosen in its Control output list, shown only when a game uses more than one. RossTalk already has a port per output.
- A game is dead, and can be ended inside its window, only when every one of its outputs gave up. One that gave up shows its own fault on the page and stays black until the game ends; the others keep playing.
- A reload keeps the accepted pictures of a button that cannot be reloaded and changes the others. When nothing else changed it is refused, so a reload that did nothing is never reported as done.
