# Graphics from the Scheduler (issue #312, owner decision Q-093)

The contract is the Scheduler's `docs/engine/GRAPHICS_1.md`. Its schemas are copied byte for byte into `scripts/lib/graphics-schemas/` with their hashes, its made-up packages into `tests/fixtures/graphics-1/`. `GRAPHICS_2.md` adds the district standings to a lineup and nothing else; its one schema is beside the others, its made-up files in `tests/fixtures/graphics-2/`. A schema whose hash changed stops the Engine from reading lineups at all.

## A package is checked before anything of it is kept

- `graphics-package.cjs` reads the zip from memory: its list of files, names, sizes, compression and total size first, then each file against `checksums.json`, then the OGraf manifest, then every field against the contract. One wrong thing refuses the whole package with the contract's own word. A field the contract does not list is refused, never ignored: an ignored one would show the maker's sample as if it were true.
- `graphics-store.cjs` unpacks into a new folder and renames it into place only after every check. A folder is named by the SHA-256 of its zip and never changes. A half-made folder is never found, and is removed by the next clean-up.
- The browser registers a graphic once by id and version, for as long as the page is open. So two packages with the same id and version and other bytes are refused (`version_conflict`).
- The package runs its own script inside the output page. It is trusted as far as the Scheduler is: whoever can write the exchange folder can already choose what is on the boards. The checks are against a broken or half-arrived package, not a hostile author.

## A graphic is one more item in an output's lineup

- It plays in the output's own page, beside the pictures, not in SPX: one Play, Next, Previous and Stop, the same switcher buttons, and the same proof that the output is black after Stop. The deck of an output holds its media first, then its graphics, one place each.
- Auto never moves onto a graphic and never leaves one. Only a press does.
- Next loads the graphic first, hidden. Until it has loaded the picture stays, so a broken graphic is a failed press and not a black board. Then the picture behind it is taken away.
- One graphic after another: the first waits unseen until the next has played in, and comes back when it can't.
- Whatever a graphic put on the page outside its own place goes with it, also when that comes late.
- A graphic plays itself out when the next item comes or Stop is pressed, for at most 1.5 seconds; then it is removed whatever its script does. The Stop buttons for a picture are as fast as before.
- Playing in is waited for at most 3 seconds. After that the press counts as done and the graphic goes on.
- Update goes to a graphic that is on, and is kept for its next Play. An Update for one that is not on changes nothing on the output.
- New pictures beside a graphic that is on do not play it again. Its files keep one address for as long as the output is open, because the page keeps the script it once loaded and that script asks for files beside itself.
- Each file is served only when the package listed it, and is checked against its hash on every read.
- Logos come from the PC's own set at `/piraiders-logos/`, which the output page also answers.

## 3D graphics (issue #353)

- CasparCG's browser has no WebGL at all while `html/enable-gpu` is false: the page asks for it and gets nothing. That is what CasparCG 2.5.1 does in `html_producer.cpp`, and `smoke-caspar-3d-windows.cjs` plays a made-up 3D graphic both ways in the real CasparCG on every change.
- So the setting is on for an output that has graphics on a PC whose graphics card draws, and off for every other: an output with pictures only stays exactly as it was, and a PC on the software renderer keeps all its processor for the outputs. There a 3D graphic fails its press with `GRAPHIC_NEEDS_3D` and the picture stays.
- **A graphic must show that the PC can draw it.** After it has played in, 10 frames in a row must come at 20 a second or more while the graphics card keeps up; until then what was on stays under it. Without them the press fails with `GRAPHIC_TOO_SLOW`, the graphic goes and what was on is back. On a PC without a card for it, 6 frames at 8 a second are enough. One long gap is forgiven, because a 3D scene is set up in one piece, for a second or more also on a fast PC. When it reaches only half beside the graphic before it, that one goes and it is judged alone; if it fails then, the one before begins again.
- Why 20: CasparCG mixes on the same card. With the first limit of 8, two graphics too heavy for a real card were accepted (22 Dec 2026, build 518), and the output got 0 to 4 new pictures a second, because little was left for CasparCG. So a graphic is refused as well when frames pile up on the card during those 10, whatever the rate.
- **A frame counts once the graphics card has drawn it.** On a real card (22 Dec 2026, build 517) a graphic with an instant script but a heavy scene passed that check at 1 to 5 frames a second. CasparCG's browser goes on asking for frames while the card is behind, so they lined up, and Stop answered while its black waited 5 seconds or more behind them. Now a frame counts when the card says so. The page asks it with a WebGL fence, from its own 3D context behind all others, because the card works in order; a 3D canvas on the page is asked too.
- A graphic gets its next frame only while fewer than 3 are not drawn yet. A card that says nothing for 5 seconds is no longer waited for. A graphic that draws outside the page's frames or in a worker is judged the same but not slowed down.
- A graphic that grew too heavy while it was on goes before the next one is tried, because it would hold that one up too. If the next one fails as well, the one that was on begins again.
- **Stop answers once the card has drawn all it was asked.** When that takes over 5 seconds it fails, and the page is given up and opened again, black. Black can leave CasparCG up to 0.3 seconds after the answer (same test). That is accepted: the page can't see CasparCG's own few frames, and a light graphic takes 0.1 as well.
- **A busy page is not a lost page.** The page has 11 seconds to answer, and once Stop was pressed 2.5, or 4 with a graphic on. What it shows stays on meanwhile. Until build 552 a page with a picture had only 2.5: on a real PC with three outputs, 3 of 280 first Plays went black that way 4 seconds later (31 Dec 2026). Its answer to a graphic's press may take 20 seconds, where a picture's has 12, because on a page that slow every step ends late. Before this, setting up the scene alone dropped the output. The other way round, a page keeps what is on for up to 11 seconds when the Engine itself hangs, not 2.5.
- **A lost page comes back by itself.** When it stopped answering while its CasparCG still runs, the Engine opens a new page in its place and puts back what was on: the picture, or the weather delay. After a Stop, also one still on its way, it stays black. A graphic or a video does not come back by itself, because it may be what held the page; nor does a test pattern. After three within five minutes of each other the next one starts that CasparCG again, which the supervisor counts, and that one starts black. The app's log says why a page was lost, and when one was slow (`APP_LOG.md`).
- These two answers are the graphic's, not the output's: they are shown for the press, also a switcher's, and leave no fault on the output.
- Not known without the stadium PC (issue #314): how fast its graphics card draws the real graphics, on three outputs at once, and whether its driver hands the browser's picture to CasparCG.

## A game's lineup of graphics

- `graphics-exchange.cjs` reads the Scheduler's list, each lineup's pointer and the lineup itself, in the same pass as the event catalog. A number that goes back, or comes again with other contents, is refused; what was accepted stays. Only lineups for a system that lists this PC are read.
- The Engine keeps what it accepted in `game-graphics.json`, so a start without the exchange folder still has its graphics.
- An item is Ready only when its whole package is here and passed every check. A package that is missing or half copied is a wait, never a fault. One graphic that is not ready is left out and the rest of the game plays.
- A version 2 lineup without a table leaves its standings graphic not Ready, so an empty table never airs. Its fields stay open: a table typed at the PC makes it Ready for the next start. A table can't be emptied again there. When the Scheduler takes one back after the game was started early, the press on that graphic fails and what is on stays. In a version 1 lineup the standings are empty until typed, as before.
- Lineups and packages change only while no game is on. The one exception is a game this PC first sees while it is on: its packages come in while no output is on, and its outputs wait for them, 3 minutes at most. A change to the game on now waits until it is over and Game Day says so.
- **A package stays all season** (owner, Dec 26, 2026), also when its game is over or it is taken off every game. Nothing removes one by itself, also not a rollover or a full drive. The owner deletes old ones on the Library page (`clear-out.md`). One case is left: another package of the same name and version takes its place, because a page can't have two, and then only when no lineup and no prepared game uses the old one. Lineups and typed words go as before, and a rehearsal's own copies keep their limit (`game-outputs.md`).
- An output with graphics only borrows the game's first media for its Caspar settings; that media is not in its deck.
- **A game with only graphics is a game** (found on a real PC, Dec 26, 2026: it said "No media assigned" and could not be opened). It is listed, opens at its window and counts as Ready, Loading or Could not load by its graphics. That also holds while its media is still unfinished in the Scheduler, or after it was removed there. A game with neither still says "No media assigned".
- Media needs a confirmation for each button; graphics never did. So the game's own time decides: the catalog's window, only while the Scheduler marks the game as playing. It is kept in `game-lineups.json`, so a start without the exchange folder still knows it, and a game on now keeps the window it had, as one with media does.
- Such a game needs at least one Ready graphic to be opened. Its profile carries the PC's settings and a label that is no button of the Scheduler's, so nothing can be read or approved by it.

## What he types at the PC

- The fields open at the bottom of the screen for the graphic he chose, filled with what the Scheduler sent. People are always empty first, and standings are when the Scheduler has no table; the maker's sample is never shown as a fact.
- What he types wins for that game, is kept in `game-graphics-typed.json` on this PC, and goes when the game is over. Only what differs from the sent words is kept, so a newer lineup's words still arrive in the other fields.
- It is told to the output and to Game Day and to nothing else: no report, log, state, SPX file or diagnostic holds it.
- Update saves first, then goes to the output when that graphic is on. A graphic plays with the newest words next time either way.
- Update never waits for the exchange folder to be read. Words typed while the game is prepared, before the renderer is there, or while an output starts again reach it as soon as it is there.
- The clock alone decides when typed words go: at the end of the game's window as the newest catalog has it, also when the exchange folder is gone. A start reads the catalog first, because the game may have moved while the PC was off.
- Newer words from the Scheduler also reach a game that was started early and still waits for its window.

## A test play in the Library

It plays the real package with sample words in a frame with no origin (`graphics-test-play.cjs`): the package's script can't read the page or send a command. Its files open for half an hour by an address nobody can guess. Logos are not shown there.

## SPX's own project

- `graphics-spx.cjs` keeps one project for a school year, `PiRaiders 2026-2027`, with one rundown for each game that has graphics, for SPX's own pages under Settings › Advanced. Nothing on Game Day plays from them. Slideshows are not in them, because SPX can't play those.
- A rundown is written again only when its game's graphics changed, never while a game is on, and goes when its game is no longer lined up. A file or project the Engine did not write is never touched.
- They hold what the Scheduler sent, never what was typed. Their files are served from the store at `/templates/piraiders-graphics/`, so nothing is copied into SPX's template folder.

## What the Scheduler is told

`capabilities.json` lists `graphics` (`piraiders-graphics/1` and `/2`, packages 1, all four needs). The Scheduler sends no graphics to a PC that does not say so.

## What only a real package can prove

Every package in the tests is made up. The first real `.ograf.zip` must confirm the member names inside `checksums.json` (the common spellings are accepted) and that real graphics draw correctly in CasparCG and over NDI on the stadium PC.
