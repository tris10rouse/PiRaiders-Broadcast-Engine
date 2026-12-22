# One game on three outputs (Q-164)

- Each output that has entries in the game gets its own runtime, built during preparation and started together at activation. An output with nothing on it has no runtime: it stays black and costs no Caspar process.
- Every output runtime is created with `manageSpx:false`. The application runs the one SPX; three outputs never start three.
- Stop goes straight to the output's renderer and never waits behind a start or restart on that output's serial chain, the same rule as the manager's priority Stop. Stop everything sends Stop to all three at once; an output with nothing on it counts as stopped.
- A command that names no output acts on the game's own output (the lowest-numbered output with entries), so today's Game Day buttons keep working until the page names outputs (Q-092).
- Exchange media keeps the provider's own cache for every output (the provider refuses any other cache folder); a local folder stage still gets its own cache per output.

## Moving an item between outputs at this PC (Q-165)

- A move is kept per game and item in `output-moves.json` beside the per-game runtime folders (an event id has no dot, so it never names a game's folder). It is written to a temp file in the same folder, synced, then renamed, so a crash leaves the old file or the new one. At most 64 games are kept, the oldest dropped first.
- At preparation his move for that game wins over the catalog's `output` (EVENT_CATALOG_3.md section 4); another game uses the Scheduler's number. A file that is not well formed is ignored (the Scheduler's numbers apply) and the next move rewrites it. A file that cannot be read right now (locked, for example) is tried three times, then again at the next preparation or move: until it reads, a preparation uses the Scheduler's numbers and a move is refused, so saved moves are never overwritten.
- A move is refused while the item is on its output: its output is showing, still drawing (a fade in or out), or faulted (its picture is unknown). This covers every runtime of that game not yet closed, so also one whose start and close both failed. Until a game hands over several buttons (Q-171), an output's index counts slides, so every entry in a showing output's lineup counts as on air.
- A move never changes a runtime that is already built: it is saved for the next preparation of the game. Whether the drag and drop on Game Day (Q-092) prepares again at once is that row's choice.
- Until Q-171 a game's item is its one selection, so a move's game and item are both the Game Day event id.

## On by themselves, only in the game's window (Q-166)

- Every 5 seconds the application looks for the one game whose window (its warm-up included) is open and loaded, then prepares and activates it, the same two steps as Start. It never launches: the outputs send black until someone or the switcher does. The supervisor of each output still starts its sender only inside the window and stops it at the end; turning on by itself adds no second way to send.
- When several media are in their window at once, none is turned on (`SEVERAL_TO_CHOOSE`). An active game cannot be replaced inside its window, so a wrong guess would lock him out until it ends. One press of Start decides. Q-171 (several media on the three outputs together) lifts this.
- The setting is `automatic` (the default) or `manual`, kept in `output-mode.json` in the machine's runtime folder, written to a temp file, synced, then renamed. A missing file is automatic for now and looked for again, so his choice counts once its folder is back. A malformed file is manual, and one that cannot be read right now turns nothing on until it reads: a doubt never puts a sender on the network. The switch he sees is Q-092's; until then `GET /game-day/api/outputs` and `POST /game-day/api/output-mode` hold it.
- Manual only stops the turning on. It never cuts a running output, never keeps a sender past the window, and leaves Start as it was.
- An event that cannot be read may be in its window too, so nothing is turned on for up to a minute (counted for each event) while the reading is tried again; after that the readable ones decide, so one broken event cannot keep a game dark.
- Only one game can be prepared at a time. A game whose window is open takes that place, also from another game he prepared early. His own preparation of the same game is used, and prepared afresh if it is refused.
- A game he turned on or ended himself inside its window is left to him: it is not turned on again by itself.
- Five minutes after its window a finished game is closed, in manual too. Left open it would hold back updates and the next game's loading. Only a game whose own window is over can be closed this way.
- Several CasparCGs run at once only when each one's browser (CEF) has its own data folder, with its own name. CEF's default folder is shared by every CasparCG of the Windows user, so the second one exits a few seconds after it starts, again after every restart. The same relative name in two different start folders is not enough either: the second one hangs. Each renderer gets `--user-data-dir=browser-<its event folder's name>`, inside its own start folder and removed with it. The browser itself still keeps no cache (`<cache-path/>`). Found and checked with two real CasparCGs on the hosted Windows runner.
- Stopping a renderer on Windows can report a failed `taskkill` although everything ended: its containment host sees the renderer die and ends the rest first. The host's own exit then confirms the stop: it leaves once the tree is gone, or Windows ends the tree with it (kill on job close). Without that exit, or when the host exits with its fault code (252), that stop still fails. After a 252 the host is gone, so a repeated stop relies on kill on job close.
- The Windows proof of a prepared event also starts two real outputs at once, for that reason.
- What it costs a PC: `docs/design/THREE_OUTPUTS_COST.md`.
