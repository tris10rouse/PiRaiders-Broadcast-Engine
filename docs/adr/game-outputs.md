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
- A move never changes a runtime that is already built: it is saved for the next preparation of the game. On Game Day he can then use the new lineup at once (below).
- A move's game is the Game Day event id; its item is the button's id in that game's lineup (a local folder event is its own single item).
- A move to no output (`output` null, issue #310) keeps the item in the game's media and off every output. A game with every item taken off is not prepared (`LINEUP_EMPTY`).
- A move may also give the item its place (issue #343): `order` names every item of that output from first to last. It is kept per game and output in the same file, under `orders`, which an older version passes over. An item that is not in it, such as one the Scheduler sent later, follows the item it follows in the Scheduler's order, also when that one can't play yet: the page and a start arrange the same whole list (`everything` in the catalog's answer). Media and graphics share one order. Without a move the graphics come after the media.
- An order counts from the next preparation, like a move. Until then Next, Previous and the switcher follow the order the game was started with, and Game Day says so. Placing an item also keeps its output for that game.

## On by themselves, only in the game's window (Q-166)

- Every 5 seconds the application looks for the one game whose window (its warm-up included) is open and loaded, then prepares and activates it, the same two steps as Start. It never launches: the outputs send black until someone or the switcher does. The supervisor of each output still starts its sender only inside the window and stops it at the end; turning on by itself adds no second way to send.
- When several games are in their window at once (two boards' or two teams' games), none is turned on (`SEVERAL_TO_CHOOSE`). An active game cannot be replaced inside its window, so a wrong guess would lock him out until it ends. One press decides: Game Day asks which game it is, and the tray icon and Health say that he is needed (also when a game's outputs could not turn on). A game he ended stays off; when another one's time comes meanwhile, he is asked the same way. One game's several buttons start together (Q-171).
- The setting is `automatic` (the default) or `manual`, kept in `output-mode.json` in the machine's runtime folder, written to a temp file, synced, then renamed. A missing file is automatic for now and looked for again, so his choice counts once its folder is back. A malformed file is manual, and one that cannot be read right now turns nothing on until it reads: a doubt never puts a sender on the network. The switch he sees is Q-092's; until then `GET /game-day/api/outputs` and `POST /game-day/api/output-mode` hold it.
- Manual only stops the turning on. It never cuts a running output, never keeps a sender past the window, and leaves Start as it was.
- An event that cannot be read may be in its window too, so nothing is turned on for up to a minute (counted for each event) while the reading is tried again; after that the readable ones decide, so one broken event cannot keep a game dark.
- Only one game can be prepared at a time. A game whose window is open takes that place, also from another game he prepared early. His own preparation of the same game is used, and prepared afresh if it is refused.
- A game he turned on or ended himself inside its window is left to him: it is not turned on again by itself.
- Five minutes after its window a finished game is closed, in manual too. Left open it would hold back updates and the next game's loading. Only a game whose own window is over can be closed this way. Start on a game that is long over is not refused: nothing can play, the page says its time is over, and it closes within seconds.
- Several CasparCGs run at once only when each one's browser (CEF) has its own data folder, with its own name. CEF's default folder is shared by every CasparCG of the Windows user, so the second one exits a few seconds after it starts, again after every restart. The same relative name in two different start folders is not enough either: the second one hangs. Each renderer gets `--user-data-dir=browser-<its event folder's name>`, inside its own start folder and removed with it. The browser itself still keeps no cache (`<cache-path/>`). Found and checked with two real CasparCGs on the hosted Windows runner.
- Stopping a renderer on Windows can report a failed `taskkill` although everything ended: its containment host sees the renderer die and ends the rest first. The host's own exit then confirms the stop: it leaves once the tree is gone, or Windows ends the tree with it (kill on job close). Without that exit, or when the host exits with its fault code (252), that stop still fails. After a 252 the host is gone, so a repeated stop relies on kill on job close.
- The Windows proof of a prepared event also starts two real outputs at once, for that reason.
- What it costs a PC: `docs/design/THREE_OUTPUTS_COST.md`.

## A whole game, every button on its output (Q-171)

- On a source machine Game Day lists games, not buttons. `playbackCatalog.read` hands the manager a `lineup`: each button's id, output and own profile, in the catalog's order. The manager groups them by output (a move at this PC first) and builds one runtime per output with all of its buttons as one deck.
- Order and output come from the Scheduler's catalog, but the approvals that allow playback do not carry them, so each catalog pass writes them, before any approval, to `game-lineups.json` beside the runtime folders (temp file, sync, rename). A cached start and an offline start read the same file. While a game is on its buttons keep their place and output (EVENT_CATALOG_3.md section 4); buttons added then go last. A malformed file is ignored and rewritten; one that cannot be read right now refuses the start rather than guess an output. So does a game with nothing saved yet (a PC just updated): the catalog is read at once and the next start works. A button the file does not name is left out until a pass names it. Only with the exchange folder gone and nothing saved does everything play on Output 1.
- Auto repeats only the item that is on, so a sponsor loop stays a loop. Next, Previous and Play go on through the whole lineup, and Auto then repeats the item they reach.
- Every button keeps its own approval, provider driver and admission token. All of them are checked at preparation, at activation and while the game runs: one button losing its approval stops the game's preparation, because a game that quietly starts without a sponsor's button is worse than one that says no.
- Buttons that are only waiting for the Scheduler are left out, so an unfinished button does not hold back the finished ones. With the exchange folder gone, so are buttons with no pinned copy on this PC. If that leaves none, all stay and the refusal gives the reason.
- An output sends only in the time all of its buttons allow (the intersection). The game counts as on, and is protected from replacement, in the time any of them allows (the union).
- A deck of several buttons serves each one's snapshot under its own number (`/piraiders/media/lineup-…/<index>/…`) and never merges the snapshots, so each file is still checked against its own signed snapshot.
- Each output's own buttons on the page name that output. RossTalk has one address for all of them (see “The switcher's buttons”).
- A game is dead, and can be ended inside its window, only when every one of its outputs gave up. One that gave up shows its own fault on the page; the others keep playing, and it can be started again (below).
- A reload keeps the accepted pictures of a button that cannot be reloaded and changes the others. When nothing else changed it is refused, so a reload that did nothing is never reported as done.

## Game Day with three outputs (issue #310, Q-092)

- **Use the new lineup now** builds the game on now again with his moves. It is refused while any output shows, draws or is faulted, because the outputs' senders restart and stay black for about a minute. The new one is prepared first; until that has worked the game keeps running as it was. If it then fails to start, or the old one fails to close once, the game is off (`LINEUP_START_FAILED`) and the application turns it on again by itself, unless he chose manual. An old one that will not close can be ended on Game Day inside its window. The rule that a game cannot be replaced inside its window stays for every other game.
- It is his press, never by itself: a drag during a break must not take the outputs away while he is still arranging.
- Play names an item and its output, and starts at that item's first picture; Next then goes on through the lineup. RossTalk's Launch still starts at the first picture.
- The preview is the same checked picture the output holds, served by its place and a tag of the output's pictures, so after a reload an old address answers nothing. It shows what this PC sends, not what a board shows.
- `GET /game-day/api/lineup/<game>` answers names, counts, outputs and states only: no event key, board key, path or hash.

## Starting one stopped output again (issue #331)

- An output whose renderer passed its restart limit is started again by a press on Game Day (`POST /game-day/api/restart-output`), inside the game's window only. One that runs, or that its supervisor is still restarting, is refused (`OUTPUT_NOT_STOPPED`).
- The game does not change: it keeps its selection, so a Stop or a Play for another output pressed meanwhile still counts. The restart is an operation of the manager, so nothing else is prepared, ended or reloaded until it is done; playback on the others never waits for it.
- The new runtime is built and admitted (every button of that output, with new admission tokens) before the old one is closed. A refusal changes nothing. If the new one then does not start, the output counts as stopped again and can be tried again.
- It comes back black, at the first picture, in the profile's mode, with the newest accepted pictures: the same as a new preparation or **Get its newest pictures**. Like a new preparation it reads the Scheduler's folder, or the copy kept on this PC when that folder is gone now, whichever the game itself was started from.
- It is his press, never by itself: a renderer that passed its limit has just failed several times, and its board needs a look first.

## A test pattern on one output (issue #333)

- Settings › NDI outputs shows one picture for each output, with the output's number in it, so he can see which board shows which output, and whether it cuts off the edge. `POST /game-day/api/test-pattern` names the output and the game.
- It is shown only in place of black. The output's own controller decides that when the press reaches its turn, so a Play that came first keeps the output (`ON_AIR`). What stands there is a state of its own, `pattern`: not an item, so no preview, no place in the lineup, and never "On the output".
- Stop takes it off, from any page and from the switcher, and so does Play. A Stop also drops every press that still waits for its turn on that output, a Play as well, so nothing comes on after it. New pictures do not. It never starts by itself, also not after a renderer starts again: that comes back black.
- It needs what a game needs: the outputs send only in the game's window or in a rehearsal, and an output with nothing lined up has no renderer. Starting a sender for a pattern alone would be a second way to put something on the network outside a window.
- While a pattern is on, **Use the new lineup now** is refused, as for anything else a board shows.
- RossTalk's list of actions does not have it, so no button of the switcher and no table can ask for it.
- The pictures are files in `ASSETS/templates/piraiders/test-pattern/`, drawn by `scripts/make-test-patterns.cjs`. A missing one refuses the press, never the game.

## Rehearsal

- On a day without a game, **Rehearse** (Settings › NDI outputs, `POST /game-day/api/rehearse`) turns the outputs on with one game's media, so the boards, the switcher's buttons and the test pattern can be tried. The owner approved sending outside a game's window for this.
- It is only ever his press. It sends for 30 minutes from that press, less when a game's warm-up comes first, and is refused when that leaves under 5 minutes or a game is on or ready.
- The time is enforced where a game's window is: by each output's own supervisor, and on Windows by the process host, which end the sender even when the rest of the application hangs. The runtime gets it as `senderWindow`. The game's own window, its approvals and what is saved for it stay as they are, so every approval check is the same as for the game itself.
- The outputs start black, as always, and nothing plays by itself.
- A game wins. When a game's time begins during a rehearsal (its window came or moved meanwhile), the opener ends the rehearsal within seconds, in manual too, and then turns the game on as usual. A rehearsal never counts as that game having been on.
- **The rehearsal media is always there** (owner, Dec 26, 2026: rehearsal had nothing to use on a PC without games). `scripts/lib/rehearsal-media.cjs` adds six made-up items on three outputs, from pictures in `ASSETS/templates/piraiders/rehearsal/` (drawn by `scripts/make-rehearsal-media.cjs`). It needs no game, no Scheduler, no Drive and no internet, and it plays through the same manager, opener and runtime as a game.
- It can't become a game: it is in no list of games, so the opener never sees it; a preparation without a rehearsal's time is refused; and its own window ended in 2000, so an output would not send for it anyway. Every picture has REHEARSAL on it.
- Game Day lists it last and opens on it only when there is no game at all. **Start the rehearsal** is there for this media only; a rehearsal with a real game's media still starts in Settings.
- A PC set up without video output (`output.type` is `none`) rehearses too. Both pages say that nothing goes to a display, and Game Day shows "Video output is off" where it would say "NDI sending".
- Its id, `piraiders-rehearsal`, and the cache folder of that name are its own: an event file with that name never plays.
- **Try a matchup** (owner, Dec 26, 2026: see the graphics with many logos, from the data already here). The rehearsal media also has, on Output 1, every graphic here that draws two schools, with any two schools this PC knows (`scripts/lib/rehearsal-matchup.cjs`). The schools come from the board lists (code and name), the colours file, the logos copied here and the lineups' own names; nothing new is asked of the Scheduler and nothing is told to it.
  - `POST /game-day/api/matchup` names the two. A graphic that is on is updated in place. The choice is kept until the program closes.
  - A rehearsal plays only copies of its own, in the cache folder `rehearsal-graphics`, one per name and version, the newest wins. After each pass, and when he opens the rehearsal media, what games brought is copied there; once no game brings one any more, the newest 12 stay. A game never reads that folder, and a rehearsal never holds on to a game's: held, an old one would keep a corrected one from the next game. **Add a graphic** puts one there by hand, from this PC only. Nothing is copied or added while an output is in use.
  - A graphic for standings or a person is left out: there is nothing true to show in it. A school without a logo here is named on the page, and its graphic asks for none.
  - These graphics are the real ones, so they don't say REHEARSAL on them, only in a date, place or event name they show. Game Day says so beside the choice.
- Ended by him (`POST /game-day/api/end-rehearsal`) or when its time is over, it is closed at once: left open it would hold back updates. Game Day says all the while that it is a rehearsal and when it ends.

## What played

- The owner wants to show a sponsor how often and how long its item was sent. `scripts/lib/play-record.cjs` looks once a second at what each output sends and notes the item, the output and the time it came on and went off. It only looks: no press waits for it and nothing on an output depends on it.
- An item counts only while its output really sends: not while a renderer starts again, not black, not the test pattern, and never in a rehearsal. A gap of more than 5 seconds between two looks (the PC slept) counts for nobody.
- It says what PiRaiders sent. No board or receiver is asked, so the page says that it proves nothing about a board.
- One file per game in the machine's runtime folder (`played/`), written on every change and every 30 seconds, so a crash loses half a minute at most. The newest 200 games are kept. The names stay on this PC: they are not in the app log, in Diagnose or in a report to the Scheduler.
- The Library shows it (`GET /game-day/api/played`, `/played/<game>`), adds up each item's time and saves it as a CSV file. Each row has the day it played on, also when the game was moved to another day later.

## The switcher's buttons (issue #311)

- One table says which GPI number does what, on which output. It is the machine file's `rossTalk.commandMap`: `"12": "2:next"`, `"99": "all:stop"`. An action alone (`"1": "launch"`) is Output 1's, as in every file before this one.
- A file with only such values keeps them and gets the pattern for the rest, on numbers it does not use: 11 to 18 for Output 2, 21 to 28 for Output 3 (last digit 1 Play, 2 Next, 3 Previous, 4 Auto, 6 Manual, 8 Stop) and 99 for Stop everything. The page writes every value with its output, so a table saved there gets nothing added.
- The game has one listener, on the machine file's address and port, from the start of the game until its window ends. Before, each output listened on its own port (the port, +1 and +2) and only Output 1 could be reached at the address the switcher is set to. The address, the port and the allowed senders are unchanged, and the two extra ports are closed.
- A button goes straight to its output's own bridge. Order, limits and Stop first are kept there, for each output alone: a slow reload on one output never holds back another. The listener belongs to the game, so an output that stopped or starts again does not silence the switcher.
- A port that is taken refuses the start (`SWITCHER_LISTEN_FAILED`), as it did when an output could not listen. A listener that breaks during a game is made once more; if that fails, Health says so and the outputs play on.
- `POST /game-day/api/switcher` checks the table by the machine file's own rules, writes only `commandMap` (a new file beside the old one, renamed over it) and then uses it at once, also for the game on now. Buttons changed by hand in the file since PiRaiders started are kept and the save is refused (`SWITCHER_FILE_CHANGED`); other settings changed by hand stay as they are.
- Try (`POST /game-day/api/switcher-try`) presses the button the same way as the switcher, for the game on now. It names the output and the action too, so a page with an older table presses nothing. It is not shown as Last heard.
- Nothing is heard while no game is on: listening then would open the port for longer than before. To set up buttons, turn a game's outputs on; they are black until Play.
- A button can also play one item: `"31": "item:Halftime"`. The item is found by the name Game Day shows for it (capitals and extra spaces do not count), on the output it is on in the game that is on, moves included. So one table serves every game of the season. The same name twice plays the first one on the lowest output. A game without that item refuses the press (`ITEM_NOT_IN_GAME`), and nothing on an output changes. The press goes to that output's own bridge like Play on the page's item, so a Stop still goes first.
- Going back to a version before this one: it refuses a machine file with `2:next` or `item:` in it. Set `commandMap` back to actions alone first.
