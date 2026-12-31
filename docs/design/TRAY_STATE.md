# The tray state: ready, working, needs you (Q-122, part 2 of Q-086)

The owner asked for the Engine to sit as an icon by the clock instead of a Command Prompt window (Q-086). The icon's
colour says one of three things. This note is how the Engine decides which; the icon itself is Q-123, Quit and
Diagnose's plain words are Q-124 (below).

## The rule (`scripts/lib/tray-state.cjs`)

One pure function, `trayState`, over what the app already knows: the app's own state (the SPX process it supervises),
the Diagnostics model (`GAME_DAY_DIAGNOSTICS.md`, with its Caspar line), this PC's media loading (Q-096) and the
catalog. It reads nothing, writes nothing and has no clock. Its answer is `{state, code, gameOn}`:

- `state`: `ready`, `working` or `needs-you`.
- `code`: one fixed reason code from a closed list (below); never a path, name, address or id.
- `gameOn`: whether a game is on now (from its warm-up to its end, or an event active on this PC). Quit asks first
  then (Q-124).

The first rule that says "needs you" wins, then the first that says "working", in the order of the lists below;
otherwise `ready` with `READY`. A value the rules do not know (a new Diagnostics state, a missing one) is
`needs-you` with `STATE_UNKNOWN`: the icon never says ready for something it cannot read.

| Code | State | When |
|---|---|---|
| `APP_STOPPED` | needs you | the app's SPX process is past its restart limit |
| `APP_STATE_UNKNOWN` | needs you | the app's own state is not one the rule knows |
| `DIAGNOSTICS_UNAVAILABLE` | needs you | the Diagnostics model could not be read |
| `STATE_UNKNOWN` | needs you | any Diagnostics, Caspar or loading value the rule does not know, or one that answers `unknown` |
| `EXCHANGE_FOLDER_UNREACHABLE`, `EXCHANGE_FOLDER_MISMATCH` | needs you | the exchange folder is gone, or is another folder |
| `CATALOG_UNAVAILABLE` | needs you | no catalog could be read |
| `CATALOG_EVENTS_SET_ASIDE` | needs you | the catalog set at least one game aside (Q-082) |
| `APPROVALS_UNREADABLE` | needs you | the approval list could not be read |
| `SOFTWARE_RENDERER_FAILED` | needs you | the bundled software renderer's mirror could not be made |
| `RENDERER_STOPPED` | needs you | the active event's renderer is past its restart limit (the dead event, Q-009) |
| `OUTPUT_STOPPED` | needs you | one of the outputs of the game on now can't start again by itself, while the others play on; it is started again on Game Day |
| `CLEANUP_FAILED` | needs you | a prepared event could not be closed |
| `PREPARATION_REFUSED` | needs you | the last preparation was refused (its code is in Diagnostics) |
| `MEDIA_COULD_NOT_LOAD` | needs you | a game's media could not be loaded onto this PC |
| `LOADING_FAILED` | needs you | the last load pass stopped with a failure code |
| `APP_STARTING`, `APP_RESTARTING`, `APP_CLOSING` | working | the app starts, restarts its SPX process, or closes |
| `CATALOG_NOT_READ` | working | just started: the first read of the Scheduler's list has not finished yet |
| `APPROVALS_NOT_READ` | working | the approval list has not been read yet |
| `PREPARING`, `CLEANING_UP` | working | an event is being prepared, or a prepared one closed |
| `NDI_SENDER_STARTING`, `RENDERER_WAITING` | working | the active event's sender starts, or its renderer waits (for its window or its first frame) |
| `MEDIA_LOADING` | working | media is loading onto this PC, or no load pass has run yet. Media that waits for the end of a game does not count |
| `READY` | ready | none of the above |

Two choices, and why:

- **Waiting for the Scheduler is ready.** Media the Scheduler has not finished, a game with no window, no media, a
  finished game: nothing on this PC can be done about them, and Game Day lists them. A set-aside game is
  "needs you": the catalog had something wrong in it, so a game may never load.
- **Paused loads during a game are ready.** While a game is on, other games' media waits by design (Q-096); the icon
  does not say "working" all game long. Media held for the game that is on now still says working.

## The route

`GET /game-day/internal/tray-state` answers `{ok:true, tray:{state, code, gameOn}}`. Like the startup identity, it
answers only this PC over `127.0.0.1` with its exact Host: another computer, listed or not, and a relay that reached
the PC on another interface get `LOCAL_ONLY`. No login and no session (the tray has neither); `GET` only; nothing in
it starts, prepares or writes anything. The route passes the app's state as `ready` (it answers); the tray host
(Q-123) gives the app's own state itself when the route cannot answer.

## The tray program (Q-134)

`native/windows/Tray.cs`, built by `scripts/build-tray.cjs` as a Windows program (no console of its own) and shipped
as `app\build\windows\PiRaiders.Tray.exe`. Per user, no administrator rights, nothing system-wide.

- **No window.** It runs `runtime\node.exe app\scripts\piraiders-app.cjs app\config\piraiders-app.json --no-browser
  --with-tray` with no console window. `--with-tray` makes the app close what it owns when its stdin ends; the tray
  holds that pipe, closes it for Quit and Restart, and Windows closes it when the tray ends. The app runs in a
  kill-on-close job of the tray's: whatever is left 20 s after the pipe closed, or when the tray itself ends, is
  ended. The browser is opened by the tray, never by the app, so it is never in that job.
- **The icon.** Green ready, amber working, red needs you, from `GET /game-day/internal/tray-state` every 3 s. While
  the app starts or restarts: working. Three failed reads in a row, or an app that ended three times in a row
  without ever answering or within a minute of starting: needs you.
- **The menu.** Open Game Day (also a double-click), Diagnose (the Health page), Restart, Quit.
- **Quit during a game (Q-124).** The menu's Quit, while the last tray-state answer said `gameOn`, asks "A game is on.
  Quit PiRaiders anyway?" (Yes / No, No the default, in front of other windows). No, or closing the question, changes
  nothing: the app keeps running. With no game on it quits at once. The last answer's `gameOn` is kept while the app
  cannot answer, so a game that was on still asks. A second start's `--quit` and Windows signing out never ask: there
  is nobody to answer. This question is the tray's only window of its own.
- **Diagnose in plain words (Q-124, issue #310).** `GET /game-day/api/diagnostics` also answers `tray` (the same rule
  as the icon). Diagnose opens `/game-day#diagnostics-section`, which goes on to Health; Health leads with it: "Nothing
  needs you.", "Working." or "Needs you." and one plain sentence per tray code (what it means and what to do). A tray
  answer the page does not know shows "Not known."; nothing is echoed. Browser tests:
  `tests/browser/game-day-health.browser.cjs`; the quit question is read from the source on Linux
  (`tests/tray-host.test.cjs`) and compiled on the Windows runner; nobody clicks it in CI.
- **The watcher.** An app that ends without Quit or Restart starts again after the courier's waits (1, 2, 5, 10, 30,
  60 s; short again after it answered and ran for a minute). It never gives up.
- **One per user.** A second start asks the first and ends with 3: no argument opens Game Day; `--at-sign-in` and
  `--no-browser` only end; `--restart` and `--quit` ask for those (4 when none runs). Exit codes: 0 quit, 2 usage,
  5 not inside an extracted PiRaiders folder (or no machine file). It prints nothing.
- **Proof.** After the Windows bench test passes, `scripts/smoke-windows-tray.cjs` runs `scripts/tray-proof.cjs` on
  the same extraction (the bench's demo machine file as the operator's): a window check that must see a real console
  window of its own control first, no console or visible window from anything the tray started, the app answers, a
  second start starts no second app, a killed app is restarted, Restart and Quit leave nothing and Quit frees the
  port. Hosted Windows CI only: no operator desktop, stadium PC, board or on-air claim.
- **How it starts (Q-135).** The Startup shortcut Setup writes runs `app\build\windows\PiRaiders.Tray.exe
  --at-sign-in` in the extracted root, so sign-in shows no console window. A shortcut to this folder's
  `Launch-PiRaiders.cmd` (what Setup wrote before) reads as `old` in Setup and Diagnose; Setup replaces it without
  asking again and says so in one fixed line. `Launch-PiRaiders.cmd` keeps its refusals (no Node, no machine file, and
  now no tray program), then starts the tray with `start` and ends at once, its window closed without the key wait;
  a second start reaches the running tray (Game Day opens; `--no-browser` and `--at-sign-in` only end).
  `Launch-PiRaiders.cmd --console` runs the app in that console without the browser, as before the icon: only the CI
  proofs that host the app under their own job use it. The bench job's tray proof adds `LAUNCHER` (the entry ends
  with 0 within 15 s, one tray and one app, no console window, a second entry start starts nothing, Quit leaves
  nothing) and `SHORTCUT` (an old shortcut in a temporary Startup folder replaced, read back as the tray with
  `--at-sign-in`).
- **The operator's documents (Q-125).** `OPERATOR-CHECKLIST.md` step 6 › The icon by the clock and `README-WINDOWS.md` ›
  The icon by the clock say what the icon is, each colour with the page's own words, the menu (Restart never asks),
  the watcher's waits and the log (`app\logs\piraiders-app.log`). `tests/windows-tray-docs.test.cjs` reads each from
  `Tray.cs`, the page script and `app-log.cjs`: a menu item, colour, wait, log name, log size or field count, or the words of a What to do or menu cell changed on one side fails it. Diagnose from the icon opens a page only once the app runs; while it keeps stopping the documents name `Diagnose-PiRaiders.cmd`.
- **The remote Game Day address (Q-136)** is on this PC's Settings › This PC, under **Game Day from another computer**. The
  console prints it only with `--console`.
